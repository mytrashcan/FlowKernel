import {apiFetch} from './access'
import {useEffect,useState} from 'react'
import {Download,GitCommitHorizontal,Play,Terminal,RefreshCw,GitBranch} from 'lucide-react'
import './builds.css'
import {GitHubEvents} from './GitHubEvents'
import {Deployments} from './Deployments'

interface Source {writable:boolean;id:string;branch:string;module:string;image:string}
interface Props {labels:Record<string,string>;writable:boolean}
interface Build {
 log_expired_at:string|null;artifact_expired_at:string|null
 source_id:string;branch:string;module_dir:string;image:string;artifact_name:string|null
 run_id:number;revision:string;sha256:string|null;artifact_size:number|null
 status:string;created_at:string;worker_name:string|null;elapsed_ms:number|null
 output:string;webhook:boolean;github_event:string|null;pr_number:number|null;github_status:string|null
}

async function get<T>(path:string):Promise<T>{
 const response=await apiFetch('/api/builds'+path,{cache:'no-store'})
 if(response.status===423)throw Error('저장소 동기화가 일시중지됐습니다. 기존 빌드는 계속 조회할 수 있습니다.')
 if(!response.ok)throw new Error('빌드 정보를 가져오지 못했습니다.')
 return response.json()
}

interface Step {
 id:string
 name:string
 needs:string[]
 status:string
 elapsedMs:number
}

function WorkflowSteps({run,labels}:{run:Build;labels:Record<string,string>}){
 const [steps,setSteps]=useState<Step[]>([])
 const [failed,setFailed]=useState(false)
 const {run_id:id,status}=run
 useEffect(()=>{
  let closed=false,timer:number
  async function poll(){
   try{
    const next=await get<Step[]>('/'+id+'/steps')
    if(!closed){setSteps(next);setFailed(false)}
   }catch{if(!closed)setFailed(true)}
   finally{
    if(!closed&&(status==='QUEUED'||status==='RUNNING'))timer=window.setTimeout(poll,850)
   }
  }
  poll()
  return ()=>{closed=true;clearTimeout(timer)}
 },[id,status])
 if(failed)return <p role="alert">단계 상태를 불러오지 못했습니다.</p>
 if(!steps.length)return null
 return <section className="workflowSteps" aria-label="워크플로 단계">
  <div className="stepSummary">
   <strong><GitBranch size={16}/>워크플로 단계</strong>
   <span>{steps.filter(s=>s.status==='SUCCEEDED').length} / {steps.length} 성공</span>
  </div>
  <ol>
   {steps.map(s=><li key={s.id} id={'step-'+id+'-'+s.id}>
    <span className={'badge '+s.status}>{labels[s.status]??s.status}</span>
    <div>
     <b>{s.name}</b> {s.id!==s.name&&<code>{s.id}</code>}
     {!!s.needs.length&&<div className="stepNeeds">선행 {s.needs.map(dep=>
      <a key={dep} href={'#step-'+id+'-'+dep}>{dep}</a>)}</div>}
    </div>
    <small>{s.elapsedMs>0?s.elapsedMs.toLocaleString()+' ms':'—'}</small>
   </li>)}
  </ol>
 </section>
}

export function Builds(props:Props){
 const [sources,setSources]=useState<Source[]>()
 const [name,setName]=useState('flowkernel')
 const [failed,setFailed]=useState(false)
 useEffect(()=>{
  let closed=false
  get<Source[]>('/sources').then(list=>{if(!closed)setSources(list)})
   .catch(()=>{if(!closed)setFailed(true)})
  return ()=>{closed=true}
 },[])
 if(sources?.length===0)return <p className="builds">접근 가능한 저장소가 없습니다. 관리자에게 프로젝트 권한을 요청하세요.</p>
 const current=sources?.find(s=>s.id===name)??sources?.[0]
 if(!current||!sources)return <p className="builds">{failed?'저장소 목록을 불러오지 못했습니다.':'저장소를 확인하고 있습니다.'}</p>
 return <BuildPanel key={current.id} {...props} writable={props.writable&&current.writable} sources={sources} current={current} change={setName}/>
}

function BuildPanel({labels,writable,sources,current,change}:Props & {
 sources:Source[];current:Source;change:(value:string)=>void
}){
 const source=current.id
 const query='?source='+encodeURIComponent(source)
 const [refresh,reload]=useState(0)
 const [loading,setLoading]=useState(true)
 const [revision,setRevision]=useState('')
 const [items,setItems]=useState<Build[]>([])
 const [selected,select]=useState<number>()
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 const [log,setLog]=useState('')
 const [reconnecting,setReconnecting]=useState(false)
 const active=items.find(item=>item.run_id===selected)??items[0]
 const id=active?.run_id
 const expired=active?.log_expired_at
 useEffect(()=>{
  let closed=false,timer:number
  async function poll(){
   try{
    const list=await get<Build[]>(query)
    if(!closed)setItems(list)
   }catch{if(!closed)setError('빌드 이력을 갱신할 수 없습니다.')}
   finally{if(!closed)timer=window.setTimeout(poll,1300)}
  }
  poll()
  return ()=>{closed=true;clearTimeout(timer)}
 },[query])
 useEffect(()=>{
  let closed=false
  setLoading(true)
  get<{revision:string}>('/source'+query).then(s=>{if(!closed)setRevision(s.revision)})
   .catch(e=>{if(!closed){setRevision('');setError(e instanceof Error?e.message:'브랜치를 확인할 수 없습니다.')}})
   .finally(()=>{if(!closed)setLoading(false)})
  return ()=>{closed=true}
 },[query,refresh])
 useEffect(()=>{
  setLog('');setReconnecting(false)
  if(!id||expired)return
  const events=new EventSource('/api/builds/'+id+'/events')
  const decoder=new TextDecoder()
  events.onopen=()=>setReconnecting(false)
  events.onerror=()=>setReconnecting(true)
  events.addEventListener('chunk',e=>{
   const text=decoder.decode(Uint8Array.from(atob(e.data),c=>c.charCodeAt(0)),{stream:true})
   setLog(prev=>prev+text)
  })
  events.addEventListener('end',()=>{
   events.close()
   const tail=decoder.decode()
   if(tail)setLog(prev=>prev+tail)
  })
  return ()=>events.close()
 },[id,expired])
 async function submit(){
  setBusy(true);setError('')
  try{
   const res=await apiFetch('/api/builds',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source,revision})})
   if(res.status===409){
    setRevision('');reload(n=>n+1)
    throw Error('브랜치가 변경됐습니다. 새 커밋을 확인하고 다시 실행하세요.')
   }
   if(res.status===423){setRevision('');throw Error('저장소 동기화가 일시중지됐습니다.')}
   if(res.status===429)throw Error('저장소 동기화가 진행 중입니다. 잠시 후 다시 시도하세요.')
   if(res.status===503)throw Error('Git에서 커밋을 가져오지 못했습니다.')
   if(!res.ok)throw Error('빌드 시작 실패 · '+res.status)
   const next=await res.json()
   select(next.id)
   setItems(await get<Build[]>(query))
  }catch(e){setError(e instanceof Error?e.message:'요청 실패')}
  finally{setBusy(false)}
 }
 return <div className="builds">
  <div className="sourcePicker">
   <label>저장소
    <select value={source} disabled={busy} onChange={e=>change(e.target.value)}>
     {sources.map(item=><option key={item.id} value={item.id}>{item.id}</option>)}
    </select>
   </label>
   {!writable&&<span>조회 전용</span>}
   <span><GitBranch size={16}/>{current.branch}</span>
   <span>경로 <code>{current.module}</code></span>
   <span>{current.image?'Docker · '+current.image:'호스트 · Go → Linux ARM64'}</span>
  </div>
  <div className="line buildActions">
   <h2>빌드 이력</h2>
   <code title={revision}><GitCommitHorizontal size={17}/>{loading?'조회 중':revision.slice(0,10)||'조회 실패'}</code>
   <button aria-label="커밋 새로고침" disabled={busy||loading} onClick={()=>{setError('');reload(n=>n+1)}}><RefreshCw size={16}/></button>
   <button className="primary" onClick={submit} disabled={!writable||!revision||busy||loading}><Play/>{busy?'동기화 중':'테스트 및 빌드'}</button>
  </div>
  {error&&<p role="alert">{error}</p>}
  {!active?<div className="empty">빌드를 시작하면 테스트 로그와 결과물이 여기에 표시됩니다.</div>:
  <div className="buildLayout">
   <aside aria-label="빌드 이력">{items.map(b=><button key={b.run_id} aria-pressed={id===b.run_id} onClick={()=>select(b.run_id)}>
    <div className="line"><strong>#{b.run_id}</strong><span className={'badge '+b.status}>{labels[b.status]}</span></div>
    <small>{b.revision.slice(0,8)} · {b.pr_number?'PR #'+b.pr_number:b.webhook?'GitHub':'수동'}</small>
    <small>{new Date(b.created_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})}</small>
   </button>)}</aside>
   <div className="buildDetail">
    <div className="line"><strong><Terminal size={16}/> #{id} · {active.worker_name??'배정 대기'}</strong>
     <small>{reconnecting?'로그 재연결 중':active.elapsed_ms==null?labels[active.status]:active.elapsed_ms+' ms'}</small></div>
    {active.image&&<WorkflowSteps key={active.run_id} run={active} labels={labels}/> }
    <pre tabIndex={0} aria-label="빌드 로그">{expired?'로그 보존 기간이 만료됐습니다.':log||'출력 대기 중'}</pre>
    <p>{active.output}</p>
    <small>{active.source_id} · {active.branch} · {active.module_dir} · {active.image||'Go · Linux ARM64'}</small>
     {active.github_event&&<small>GitHub · {active.github_event} · {active.github_status??'상태 미전송'}</small>}
    <small>Git SHA · {active.revision}</small>
    {active.sha256&&active.status==='SUCCEEDED'&&<>
     <small>SHA-256 · {active.sha256}</small>
     {active.artifact_expired_at?<small>산출물 보존 기간 만료</small>:<a className="download" href={'/api/builds/'+id+'/artifact'} download><Download size={16}/> {active.artifact_name||'실행 파일'} 다운로드 · {(active.artifact_size??0).toLocaleString()} B</a>}
    </>}
   </div>
  </div>}
  <GitHubEvents source={source} runs={items.map(item=>item.run_id)} select={select}/>
  <Deployments source={source} run={active} writable={writable&&!active?.pr_number}/>
 </div>
}
