// Requires a successful scripts/dev.ps1 build and scripts/pg-tools.ps1 on Windows.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {randomBytes,createHash} from 'node:crypto'
import {readFile,writeFile,mkdir,rm,mkdtemp} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'

const root=fileURLToPath(new URL('../',import.meta.url))
const tools=join(root,'.tools')
const password=(await readFile(join(root,'.data/password'),'utf8')).trim()
const temp=await mkdtemp(join(root,'.data','multi-'))
const db='fk_sources_'+randomBytes(10).toString('hex')
const admin=randomBytes(24).toString('hex')
const sources=[
 {id:'ledger',origin:join(temp,'ledger'),branch:'main',module:'.'},
 {id:'reports',origin:join(temp,'reports'),branch:'release/v2',module:'cmd/reports'}
]
const config=join(temp,'sources.json')
const sql=statement=>execFileSync(join(tools,'pgcli/psql.exe'),['-X','-w','-v','ON_ERROR_STOP=1',
 '-h','127.0.0.1','-p','55432','-U','flowkernel','-d','postgres','-c',statement],
 {env:{...process.env,PGPASSWORD:password},timeout:20000})
function git(source,...args){
 return execFileSync('git',['-c','core.autocrlf=false','-c','maintenance.auto=false','-c','user.name=Fixture','-c','user.email=fixture@localhost',
  '-c','commit.gpgsign=false',...args],{cwd:source.origin,encoding:'utf8',timeout:15000}).trim()
}

let base,cookie='',csrf=''
async function request(path,status=200,body){
 const response=await fetch(base+path,{signal:AbortSignal.timeout(200000),redirect:'error',
  headers:{cookie,'X-CSRF-TOKEN':csrf,...(body instanceof URLSearchParams?{}:{'Content-Type':'application/json'})},
  method:body?'POST':'GET',body:body instanceof URLSearchParams?body:JSON.stringify(body)})
 for(const line of response.headers.getSetCookie())if(line.startsWith('JSESSIONID='))cookie=line.split(';')[0]
 assert.equal(response.status,status,path+' HTTP '+response.status)
 return response
}
const json=async(...args)=>(await request(...args)).json()
async function build(source){
 const query='?source='+source.id
 const {revision,ref,module}=await json('builds/source'+query)
 assert.equal(revision,git(source,'rev-parse','HEAD'))
 assert.equal(ref,source.branch)
 assert.equal(module,source.module)
 const {id}=await json('builds',202,{source:source.id,revision})
 const events=await (await request('builds/'+id+'/events')).text()
 const log=await readFile(join(temp,'builds',String(id),'build.log'),'utf8')
 assert.match(events,/^data: ?SUCCEEDED$/m,log)
 assert.ok(log.includes(revision)&&log.includes('TestBuild'))
 const list=await json('builds'+query)
 assert.equal(list.length,1)
 const [row]=list
 assert.equal(row.run_id,id)
 assert.equal(row.source_id,source.id)
 assert.equal(row.revision,revision)
 assert.equal(row.branch,source.branch)
 assert.equal(row.module_dir,source.module)
 const res=await request('builds/'+id+'/artifact')
 assert.ok(res.headers.get('content-disposition').endsWith(source.id+'-linux-arm64-'+id))
 const bytes=Buffer.from(await res.arrayBuffer())
 assert.equal(bytes.length,row.artifact_size)
 assert.equal(bytes.readUInt16LE(18),183)
 assert.equal(createHash('sha256').update(bytes).digest('hex'),row.sha256)
 console.log(source.id,ref,revision,row.worker_name,row.sha256)
 return row.sha256
}

let created=false,child,exited,timer
try {
 for(const source of sources){
  const dir=join(source.origin,source.module)
  await mkdir(dir,{recursive:true})
  git(source,'init','-q','-b',source.branch)
  await writeFile(join(dir,'go.mod'),'module example.org/'+source.id+'\n\ngo 1.25\n')
  await writeFile(join(dir,'main.go'),'package main\nfunc main(){ println("'+source.id+'") }\n')
  await writeFile(join(dir,'main_test.go'),'package main\nimport "testing"\nfunc TestBuild(t *testing.T){main()}\n')
  git(source,'add','.')
  git(source,'commit','-qm','fixture')
 }
 await writeFile(config,JSON.stringify(sources))
 sql('CREATE DATABASE '+db+' TEMPLATE template0')
 created=true
 const env={...process.env,SPRING_DATASOURCE_PASSWORD:password,FLOWKERNEL_REPO:root,
  FLOWKERNEL_BUILDS:join(temp,'builds'),FLOWKERNEL_SOURCES:config,FLOWKERNEL_ADMIN_PASSWORD:admin,
  FLOWKERNEL_TOKEN:randomBytes(32).toString('hex'),FLOWKERNEL_WORKER:join(tools,'worker.exe'),
  GOCACHE:join(tools,'go-cache'),GOPATH:join(tools,'gopath'),PATH:join(tools,'go/bin')+';'+process.env.PATH}
 delete env.FLOWKERNEL_WEBHOOK_SECRET
 child=spawn(join(tools,'jdk/bin/java.exe'),['-jar',join(root,'server/target/server-0.10.0-SNAPSHOT.jar'),
  '--spring.datasource.url=jdbc:postgresql://127.0.0.1:55432/'+db,'--server.address=127.0.0.1','--server.port=0',
  '--flowkernel.grpc-port=0','--flowkernel.local-workers=true'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']})
 exited=new Promise(resolve=>child.once('exit',resolve))
 child.stderr.resume()
 base=await new Promise((resolve,reject)=>{
  let logs=''
  timer=setTimeout(()=>reject(Error('Server startup timed out')),60000)
  child.once('error',reject)
  child.once('exit',()=>reject(Error('Server exited early')))
  child.stdout.on('data',chunk=>{
   logs=(logs+chunk).slice(-8192)
   const port=logs.match(/Tomcat started on port (\d+)/)?.[1]
   if(port&&logs.includes('Started FlowKernel in '))resolve('http://127.0.0.1:'+port+'/api/')
  })
 })
 clearTimeout(timer)
 await request('builds/sources',401)
 csrf=(await json('session')).csrf
 for(let i=0;i<20;i++){
  const auth=await fetch(base+'login',{method:'POST',headers:{cookie,'X-CSRF-TOKEN':csrf},
   body:new URLSearchParams({username:'admin',password:admin}),signal:AbortSignal.timeout(5000)})
  if(auth.status===204){
   for(const line of auth.headers.getSetCookie())if(line.startsWith('JSESSIONID='))cookie=line.split(';')[0]
   break
  }
  assert.equal(auth.status,401)
  await delay(250)
 }
 const session=await json('session')
 assert.equal(session.username,'admin')
 csrf=session.csrf
 const list=await json('builds/sources')
 assert.deepEqual(list.map(item=>item.id),['flowkernel','ledger','reports'])
 assert.ok(list.every(item=>!('origin' in item)))
 const stale=(await json('builds/source?source=ledger')).revision
 git(sources[0],'commit','--allow-empty','-qm','advance branch')
 await request('builds',409,{source:'ledger',revision:stale})
 await request('builds',404,{source:'unknown',revision:stale})
 assert.deepEqual(await json('builds'),[])
 const results=await Promise.all(sources.map(build))
 assert.notEqual(results[0],results[1])
 assert.deepEqual(await json('builds?source=flowkernel'),[])
 console.log('Verified independent builds, stale and unknown source rejection, and filtered history.')
} finally {
 clearTimeout(timer)
 if(child?.pid){
  if(child.exitCode===null)execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'})
  await exited
 }
 try{
  if(created)sql('DROP DATABASE '+db+' WITH (FORCE)')
 }finally{
  await rm(temp,{recursive:true,force:true,maxRetries:4,retryDelay:500})
 }
}
