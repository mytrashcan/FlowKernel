import {useEffect,useState,type FormEvent,type ReactNode} from 'react'
import {Layers,LogIn,RefreshCw,UserPlus} from 'lucide-react'
import './access.css'
import {Repositories} from './Repositories'
import {Retention} from './Retention'

export const roles={ADMIN:'관리자',OPERATOR:'운영자',VIEWER:'조회자'}
type Role=keyof typeof roles
export interface Identity {environment:string;username:string;role:Role;csrf:string}
let csrf=''
async function session():Promise<Identity>{
 const res=await fetch('/api/session',{cache:'no-store'})
 if(!res.ok)throw Error('세션을 확인하지 못했습니다.')
 const identity=await res.json()
 csrf=identity.csrf
 return identity
}
export async function apiFetch(path:string,options:RequestInit={}){
 const headers=new Headers(options.headers)
 if(options.method==='POST') headers.set('X-CSRF-TOKEN',csrf)
 const res=await fetch(path,{...options,headers})
 if(res.status===401)window.dispatchEvent(new Event('session-expired'))
 return res
}

export function Access({children}:{children:(identity:Identity,logout:()=>void)=>ReactNode}){
 const [identity,setIdentity]=useState<Identity>()
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 useEffect(()=>{
  let active=true
  async function reload(){
   try{
    const next=await session()
    if(active)setIdentity(next)
   }catch{if(active)setError('서버에 연결할 수 없습니다.')}
  }
  function expire(){setIdentity(undefined);setError('세션이 만료됐습니다. 다시 로그인하세요.');reload()}
  reload()
  window.addEventListener('session-expired',expire)
  return ()=>{active=false;window.removeEventListener('session-expired',expire)}
 },[])
 async function login(e:FormEvent<HTMLFormElement>){
  e.preventDefault()
  const fields=new FormData(e.currentTarget)
  const body=new URLSearchParams()
  fields.forEach((v,k)=>body.set(k,String(v)))
  setBusy(true);setError('')
  try{
   const res=await fetch('/api/login',{method:'POST',body,headers:{'X-CSRF-TOKEN':csrf}})
   if(!res.ok) setError(res.status===401?'계정 또는 비밀번호를 확인하세요.':'로그인을 다시 시도하세요.')
   setIdentity(await session())
  }catch{setError('서버에 연결할 수 없습니다.')}
  finally{setBusy(false)}
 }
 async function logout(){
  try{
   const res=await apiFetch('/api/logout',{method:'POST'})
   if(!res.ok)throw Error()
   setIdentity(undefined)
   setError('')
   setIdentity(await session())
  }catch{setError('로그아웃을 확인하지 못했습니다. 다시 시도하세요.')}
 }
 if(identity?.username)return <>{error&&<div role="alert">{error}</div>}{children(identity,logout)}</>
 return <div className="accessPage">
  <article>
   <h1><Layers/> FlowKernel</h1>
   <h2>운영 콘솔 로그인</h2>
   {identity?<form onSubmit={login}>
    <label>사용자 이름<input name="username" autoComplete="username" autoFocus required/></label>
    <label>비밀번호<input name="password" type="password" autoComplete="current-password" required/></label>
    <button className="primary" disabled={busy}><LogIn/>로그인</button>
   </form>:!error?<small>연결 중…</small>:<button onClick={()=>location.reload()}>다시 연결</button>}
   {error&&<p role="alert">{error}</p>}
  </article>
 </div>
}

interface Account {username:string;role:Role;enabled:boolean}
interface Secret {source_id:string;name:string;updated_at:string}
interface Grant {username:string;source:string;role:'VIEWER'|'OPERATOR'}
interface Audit {id:number;actor:string;created_at:string;action:string;target:string|null;response_code:number}
export function Admin({username}:{username:string}){
 const [users,setUsers]=useState<Account[]>([])
 const [grants,setGrants]=useState<Grant[]>([])
 const [projects,setProjects]=useState<{id:string;image:string}[]>([])
 const [secrets,setSecrets]=useState<Secret[]>([])
 const [secretError,setSecretError]=useState('')
 const [project,selectProject]=useState('')
 const [events,setEvents]=useState<Audit[]>([])
 const [actor,setActor]=useState('')
 const [error,fail]=useState('')
 const [busy,setBusy]=useState(false)
 async function refresh(){
  try{
   const [u,a,p,g,k]=await Promise.all([apiFetch('/api/admin/users'),
    apiFetch('/api/admin/audit?actor='+encodeURIComponent(actor)),
    apiFetch('/api/builds/sources'),apiFetch('/api/admin/projects'),apiFetch('/api/admin/secrets')])
   if(!u.ok||!a.ok||!p.ok||!g.ok||!k.ok)throw Error()
   setSecrets(await k.json());setProjects(await p.json());setGrants(await g.json())
   setUsers(await u.json());setEvents(await a.json())
  }catch{fail('관리 기록을 불러올 수 없습니다.')}
 }
 useEffect(()=>{refresh()},[actor])
 async function change(path:string,data:unknown,form?:HTMLFormElement){
  fail('');setBusy(true)
  try{
   const res=await apiFetch('/api/admin/users'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
   if(!res.ok)throw Error(res.status===409?'중복 계정이거나 변경할 수 없는 계정입니다.':'계정명과 비밀번호 조건을 확인하세요.')
   form?.reset()
   await refresh()
  }catch(e){fail(e instanceof Error?e.message:'처리에 실패했습니다.')}
  finally{setBusy(false)}
 }
 const ids=[...new Set([...projects.map(p=>p.id),...grants.map(g=>g.source),...secrets.map(s=>s.source_id)])]
 const current=ids.includes(project)?project:ids[0]
 const registered=projects.some(p=>p.id===current)
 async function grant(user:string,role:string){
  if(!confirm(user+' 계정의 '+current+' 접근 권한을 변경하고 기존 세션을 종료할까요?'))return
  fail('');setBusy(true)
  try{
   const res=await apiFetch('/api/admin/projects/'+current+'/'+user,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({role})})
   if(!res.ok)throw Error()
   await refresh()
  }catch{fail('프로젝트 권한을 변경하지 못했습니다. 계정과 저장소 설정을 확인하세요.')}
  finally{setBusy(false)}
 }
 const stored=secrets.filter(s=>s.source_id===current)
 async function saveSecret(name:string,form?:HTMLFormElement){
  const exists=stored.some(s=>s.name===name)
  if(exists&&!confirm(current+' 프로젝트의 '+name+(form?' 값을 교체할까요?':' 항목을 삭제할까요?')))return
  setSecretError('');setBusy(true)
  try{
   const body=form?JSON.stringify({value:new FormData(form).get('value')}):undefined
   form?.reset()
   const res=await apiFetch('/api/admin/secrets/'+current+'/'+name+(form?'':'/remove'),{
    method:'POST',headers:{'Content-Type':'application/json'},body})
   if(!res.ok)throw Error(res.status===503?'서버 암호화 키가 설정되지 않았습니다.':'시크릿 이름과 값의 형식을 확인하세요.')
   await refresh()
  }catch(e){setSecretError(e instanceof Error?e.message:'시크릿 변경에 실패했습니다.')}
  finally{setBusy(false)}
 }
 const options=Object.entries(roles).map(([key,text])=><option key={key} value={key}>{text}</option>)
 return <div className="admin">
  <h2>사용자 관리</h2>
  <form onSubmit={e=>{e.preventDefault();change('',Object.fromEntries(new FormData(e.currentTarget)),e.currentTarget)}}>
   <label>사용자 이름<input name="username" pattern="[a-z][a-z0-9_\-]{2,31}" placeholder="영문 소문자로 시작" required/></label>
   <label>초기 비밀번호<input name="password" autoComplete="new-password" type="password" minLength={12} required/></label>
   <label>권한<select name="role" defaultValue="VIEWER">{options}</select></label>
   <button className="primary" disabled={busy}><UserPlus/>계정 추가</button>
  </form>
  <small>이름은 소문자·숫자·밑줄·하이픈 3~32자, 비밀번호는 12자 이상 72바이트 이내입니다.</small>
  {error&&<p role="alert">{error}</p>}
  <div className="scroll"><table><thead><tr><th>계정</th><th>권한</th><th>상태</th><th>접근 관리</th></tr></thead>
  <tbody>{users.map(u=>{
   const locked=u.username===username||u.username==='admin'||busy
   const update=(role:string,enabled:boolean)=>{
    if(confirm(u.username+' 계정 설정을 변경하고 기존 세션을 종료할까요?'))change('/'+u.username,{role,enabled})
   }
   return <tr key={u.username}><td>{u.username}</td>
    <td><select disabled={locked} aria-label={u.username+' 권한'} value={u.role} onChange={e=>update(e.target.value,u.enabled)}>{options}</select></td>
    <td>{u.enabled?'활성':'비활성'}</td><td><button disabled={locked} onClick={()=>update(u.role,!u.enabled)}>{u.enabled?'비활성화':'활성화'}</button></td></tr>
  })}</tbody></table></div>
  <Repositories changed={async id=>{await refresh();selectProject(id);setSecretError('')}}/>
  <div className="line">
   <h2>프로젝트 권한</h2>
   <select aria-label="권한 관리 저장소" disabled={busy} value={current??''} onChange={e=>{selectProject(e.target.value);setSecretError('')}}>
    {ids.map(id=><option key={id} value={id}>{id}{projects.some(p=>p.id===id)?'':' · 등록 해제'}</option>)}
   </select>
  </div>
  <small>관리자는 모든 프로젝트를 관리합니다. 계정 권한이 조회자이면 빌드를 실행할 수 없습니다.</small>
  <div className="scroll"><table>
   <thead><tr><th>사용자</th><th>계정 권한</th><th>프로젝트 권한</th></tr></thead>
   <tbody>{users.filter(u=>u.role!=='ADMIN').map(u=>{
    const role=grants.find(g=>g.source===current&&g.username===u.username)?.role??'NONE'
    return <tr key={u.username}><td>{u.username}{!u.enabled&&' · 비활성'}</td><td>{roles[u.role]}</td>
     <td><select aria-label={u.username+' 프로젝트 권한'} disabled={busy||!current}
       value={role} onChange={e=>grant(u.username,e.target.value)}>
      <option value="NONE">접근 불가</option><option disabled={!registered} value="VIEWER">조회</option>
      {u.role==='OPERATOR'&&<option disabled={!registered} value="OPERATOR">조회 및 실행</option>}
     </select></td></tr>
   })}</tbody>
  </table></div>
  <div className="line">
   <h2>빌드 시크릿 · {current}</h2>
  </div>
  {projects.find(p=>p.id===current)?.image?<div>
   <small>신뢰하는 저장소에만 등록하세요. 버전 2 단계에서 요청한 값은 저장 후 다시 볼 수 없습니다.</small>
   <form key={current} className="secretForm" autoComplete="off" onSubmit={e=>{
    e.preventDefault();saveSecret(String(new FormData(e.currentTarget).get('name')),e.currentTarget)
   }}>
    <label>이름<input name="name" pattern="FK_[A-Z][A-Z0-9_]{0,47}" placeholder="FK_API_TOKEN" required/></label>
    <label>값<input name="value" type="password" autoComplete="new-password" pattern="[ -~]{8,4096}" placeholder="인쇄 가능한 ASCII 8~4096자" required/></label>
    <button className="primary" disabled={busy}>시크릿 저장</button>
   </form>
  </div>:<small>Docker 이미지가 등록된 프로젝트에서만 시크릿을 추가할 수 있습니다.</small>}
  {secretError&&<p role="alert">{secretError}</p>}
  {!!stored.length&&<div className="scroll"><table>
   <thead><tr><th>이름</th><th>변경 시각 · 서울</th><th>관리</th></tr></thead>
   <tbody>{stored.map(s=><tr key={s.name}><td><code>{s.name}</code></td>
    <td>{new Date(s.updated_at).toLocaleString('sv-SE',{timeZone:'Asia/Seoul'})}</td>
    <td><button disabled={busy} onClick={()=>saveSecret(s.name)}>삭제</button></td></tr>)}</tbody>
  </table></div>}
  {registered&&<Retention key={current} source={current}/>}
  <div className="line">
   <h2>감사 로그</h2>
   <select value={actor} aria-label="감사 로그 사용자" onChange={e=>setActor(e.target.value)}>
    <option value="">전체 · 최근 100건</option>{[...new Set([...users.map(u=>u.username),'anonymous','github','system:retention'])].map(a=><option key={a}>{a}</option>)}
   </select>
   <button onClick={refresh}><RefreshCw/>새로고침</button>
  </div>
  <div className="scroll"><table><thead><tr><th>서울 시각</th><th>사용자</th><th>요청</th><th>대상</th><th>응답</th></tr></thead>
   <tbody>{events.map(e=><tr key={e.id}><td>{new Date(e.created_at).toLocaleString('sv-SE',{timeZone:'Asia/Seoul'})}</td>
    <td>{e.actor}</td><td><code>{e.action}</code></td><td>{e.target??'—'}</td>
    <td><span className={'badge '+(e.response_code<400?'SUCCEEDED':'FAILED')}>{e.response_code}</span></td></tr>)}</tbody>
  </table></div>
 </div>
}
