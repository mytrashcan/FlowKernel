import {useEffect,useState} from 'react'
import {apiFetch} from './access'
import {RefreshCw} from 'lucide-react'

interface Release {
 id:number;run_id:number;environment:string;status:string;requested_by:string;decided_by:string|null
 requested_at:string;revision:string;sha256:string;detail:string|null;previous_id:number|null
}
interface History {items:Release[];environments:string[];admin:boolean;username:string}
const names:Record<string,string>={development:'개발',staging:'스테이징',production:'운영',
 PENDING:'승인 대기',REJECTED:'반려',DEPLOYING:'배포 중',SUCCEEDED:'배포 성공',FAILED:'배포 실패',
 ROLLED_BACK:'자동 롤백 완료',ROLLBACK_FAILED:'복구 필요',PRECHECK_FAILED:'배포 전 검증 실패',
 FIRST_RELEASE_REMOVED:'첫 배포 실패 · 파일 제거',PREVIOUS_HEALTHY:'이전 버전 정상',HEALTHY:'상태 확인 완료',
 RECOVERY_REQUIRED:'이전 버전과 상태 확인 주소를 점검하세요.'}

export function Deployments({source,run,writable}:{source:string;run?:{run_id:number;sha256:string|null;artifact_expired_at:string|null};writable:boolean}){
 const [history,setHistory]=useState<History>()
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 const [refresh,reload]=useState(0)
 useEffect(()=>{
  let closed=false
  async function read(){
   try{
    const response=await apiFetch('/api/deployments?source='+encodeURIComponent(source))
    if(!response.ok)throw Error()
    const result=await response.json()
    if(!closed)setHistory(result)
   }catch{if(!closed)setError('배포 이력을 불러오지 못했습니다.')}
  }
  read()
  const timer=setInterval(read,15000)
  return ()=>{closed=true;clearInterval(timer)}
 },[source,refresh])
 async function submit(path:string,body:object,message:string){
  if(!confirm(message))return
  setBusy(true);setError('')
  try{
   const r=await apiFetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
   if(!r.ok)throw Error(r.status===409?'대상 또는 승인 상태가 변경됐습니다.':'배포 요청에 실패했습니다. ('+r.status+')')
  }catch(e){setError(e instanceof Error?e.message:'요청 실패')}
  finally{setBusy(false);reload(n=>n+1)}
 }
 if(!history?.environments.length&&!history?.items.length&&!error)return null
 return <section className="deployments">
  <div className="line"><h2>배포 이력</h2><button disabled={busy} aria-label="배포 새로고침" onClick={()=>{setError('');reload(n=>n+1)}}><RefreshCw size={16}/></button></div>
  {error&&<p role="alert">{error}</p>}
  {writable&&run?.sha256&&!run.artifact_expired_at&&<div className="line">
   <strong>#{run.run_id} 배포 요청</strong>
   {history?.environments.map(environment=><button key={environment} disabled={busy||history.items.some(r=>r.environment===environment&&['PENDING','DEPLOYING','ROLLBACK_FAILED'].includes(r.status))}
    onClick={()=>submit('deployments',{run:run.run_id,sha256:run.sha256,environment},source+' #'+run.run_id+' · '+names[environment]+' 배포를 요청할까요?')}>{names[environment]}</button>)}
  </div>}
  {history?.items.map(row=>{
   const action=(action:string,label:string,disabled=false)=><button disabled={busy||disabled} onClick={()=>submit('admin/deployments/'+row.id,{action,sha256:row.sha256},
    source+' · '+names[row.environment]+' · 빌드 #'+row.run_id+'\nSHA-256 '+row.sha256+'\n'+label+'할까요?')}>{label}</button>
   const self=row.environment==='production'&&history.username===row.requested_by
   return <article key={row.id}>
    <div className="line"><strong>배포 {row.id} · {names[row.environment]} · 빌드 #{row.run_id}</strong>
     <span className={'badge '+row.status}>{names[row.status]}</span></div>
    <small>{new Date(row.requested_at).toLocaleString('ko-KR')} · 요청 {row.requested_by} {row.decided_by&&' · 처리 '+row.decided_by}</small>
    {row.detail&&<p>{names[row.detail]} {row.previous_id&&' · 이전 배포 '+row.previous_id}</p>}
    <details open={row.status==='PENDING'}><summary>커밋 및 산출물 확인</summary><code>Git {row.revision}</code><code>SHA-256 {row.sha256}</code></details>
    {history.admin&&row.status==='PENDING'&&<div className="line">{self&&<small>다른 관리자의 승인이 필요합니다.</small>}{action('reject','반려')}{action('approve','승인 후 배포',self)}</div>}
    {history.admin&&row.status==='ROLLBACK_FAILED'&&action('retry','롤백 재시도')}
   </article>
  })}
 </section>
}
