import {useEffect,useState,type FormEvent} from 'react'
import {GitBranch,KeyRound,Plus,RefreshCw} from 'lucide-react'
import {apiFetch} from './access'

interface Source {id:string;origin:string;branch:string;module:string;image:string}
interface Repo {source:Source;enabled:boolean;authenticated:boolean;generation:number;allowed:boolean}
interface Catalog {items:Repo[];hosts:string[];canEncrypt:boolean}
const base='/api/admin/sources'

function Credentials(){
 return <>
  <label>Git 사용자 이름<input name="gitUser" required autoComplete="off" maxLength={128} placeholder="읽기 전용 계정"/></label>
  <label>읽기 토큰<input name="gitToken" type="password" required minLength={8} maxLength={4096} autoComplete="new-password"/></label>
 </>
}

export function Repositories({changed}:{changed:(id:string)=>Promise<void>}){
 const [catalog,setCatalog]=useState<Catalog>()
 const [editing,edit]=useState('')
 const [authenticated,useToken]=useState(false)
 const [busy,setBusy]=useState(false)
 const [message,show]=useState('')
 const [error,fail]=useState('')
 async function load(){
  try{
   const res=await apiFetch(base,{cache:'no-store'})
   if(!res.ok)throw Error()
   setCatalog(await res.json())
  }catch{fail('저장소 목록을 불러올 수 없습니다.')}
 }
 useEffect(()=>{load()},[])
 function toggle(id:string){edit(id===editing?'':id);useToken(false);fail('');show('')}
 async function submit(id:string,action:string,body:object){
  setBusy(true);show('');fail('')
  try{
   const path=action==='create'?base:base+'/'+id+'/'+action
   const res=await apiFetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
   if(!res.ok){
    const messages:Record<number,string>={
     400:'저장소 주소, 브랜치, 경로, 이미지와 인증 정보 형식을 확인하세요.',
     403:'서버에서 허용한 HTTPS 호스트만 사용할 수 있습니다.',
     409:'이미 사용된 ID이거나 설정이 변경됐습니다. 목록을 확인하세요.',
     429:'저장소를 동기화하고 있습니다. 잠시 후 다시 시도하세요.',
     503:'연결에 실패했습니다. 브랜치, 읽기 권한, 인증서와 서버 암호화 키를 확인하세요.'
    }
    if(res.status===409)await load()
    throw Error(messages[res.status]??'저장소 요청에 실패했습니다.')
   }
   const result=await res.json()
   edit('');useToken(false)
   await Promise.all([load(),changed(id)])
   show(id+' · '+(result.revision?'연결 확인 완료 · '+result.revision.slice(0,12):'설정을 변경했습니다.'))
  }catch(e){fail(e instanceof Error?e.message:'연결에 실패했습니다.')}
  finally{setBusy(false)}
 }
 function save(e:FormEvent<HTMLFormElement>,repo?:Repo){
  e.preventDefault()
  const form=e.currentTarget
  const data=new FormData(form)
  const text=(name:string)=>String(data.get(name)??'')
  const credentials={username:text('gitUser'),token:text('gitToken')}
  const input=form.querySelector<HTMLInputElement>('[name=gitToken]')
  if(input)input.value=''
  if(repo)return submit(repo.source.id,'rotate',{generation:repo.generation,...credentials})
  const source={id:text('id'),origin:text('origin'),branch:text('branch'),module:text('module'),image:text('image')}
  return submit(source.id,'create',{source,...credentials})
 }
 return <section className="repoAdmin">
  <div className="line">
   <h2>저장소 관리</h2>
   <button disabled={busy} aria-label="저장소 목록 새로고침" onClick={()=>{fail('');load()}}><RefreshCw/></button>
   <button disabled={busy||!catalog?.hosts.length} className="primary" onClick={()=>toggle('+')}><Plus/>{editing==='+'?'닫기':'저장소 추가'}</button>
  </div>
  <small>허용 호스트 · {catalog?.hosts.join(', ')||'없음'} · 서버 설정 파일에 등록한 저장소는 해당 파일에서 관리합니다.</small>
  {editing==='+'&&<form autoComplete="off" onSubmit={e=>save(e)}>
   <label>프로젝트 ID<input name="id" pattern="[a-z][a-z0-9_\-]{0,39}" placeholder="ledger" required/></label>
   <label className="wide">HTTPS 저장소 주소<input type="url" name="origin" placeholder="https://github.com/team/ledger.git" required maxLength={512}/></label>
   <label>브랜치<input name="branch" defaultValue="main" required/></label>
   <label>빌드 경로<input name="module" defaultValue="." required/></label>
   <label>Docker 이미지<input name="image" required placeholder="python:3.13-slim"/></label>
   <label>Git 인증<select value={authenticated?'token':'public'} onChange={e=>useToken(e.target.value==='token')}>
    <option value="public">공개 저장소</option>
    <option value="token" disabled={!catalog?.canEncrypt}>읽기 토큰{catalog?.canEncrypt?'':' · 키 설정 필요'}</option>
   </select></label>
   {authenticated&&<Credentials/>}
   <small className="wide">등록 후 ID와 주소는 고정됩니다. 신뢰하는 브랜치와 미리 준비한 이미지를 사용하세요.</small>
   <button disabled={busy} className="primary">연결 확인 후 등록</button>
  </form>}
  {catalog?.items.map(repo=>{
   const {source:s,enabled,authenticated,allowed,generation}=repo
   const action=(op:string)=>submit(s.id,op,{generation})
   return <div className="repoRow" key={s.id}>
    <div className="line"><GitBranch size={16}/><strong>{s.id}</strong>
     <span className={'badge '+(allowed&&enabled?'SUCCEEDED':'WAITING')}>{!allowed?'호스트 차단':enabled?'활성':'일시중지'}</span>
     <span>{authenticated?'토큰 인증':'인증 없음'}</span>
    </div>
    <code>{s.origin}</code>
    <small>{s.branch} · {s.module==='.'?'루트':s.module} · {s.image}</small>
    <div className="line">
     <button disabled={busy||!allowed} onClick={()=>action('check')}>연결 확인</button>
     <button disabled={busy||!allowed&&!enabled} onClick={()=>action(enabled?'pause':'resume')}>{enabled?'일시중지':'재개'}</button>
     <button disabled={busy||!allowed||!catalog.canEncrypt} onClick={()=>toggle(s.id)}><KeyRound/>{editing===s.id?'닫기':authenticated?'토큰 교체':'토큰 등록'}</button>
     {authenticated&&<button disabled={busy} onClick={()=>{if(confirm(s.id+'의 저장된 인증 정보를 삭제하고 새 빌드를 중지할까요?'))action('forget')}}>인증 삭제</button>}
    </div>
    {editing===s.id&&<form autoComplete="off" onSubmit={e=>save(e,repo)}>
     <Credentials/>
     <button disabled={busy}>확인 후 저장</button>
    </form>}
   </div>
  })}
  {busy&&<p role="status">처리 중…</p>}
  {message&&<p role="status">{message}</p>}
  {error&&<p role="alert">{error}</p>}
 </section>
}
