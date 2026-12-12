import {useEffect,useState} from 'react'
import {apiFetch} from './access'
import {Archive,Search,Trash2} from 'lucide-react'

interface Policy {logDays:number;artifactDays:number;keepLast:number;enabled:boolean;generation:number}
interface Item {id:number;log:boolean;artifact:boolean;bytes:number;blocked:boolean}
interface Plan {policy:Policy;items:Item[];bytes:number;more:boolean;token:string}
interface Result {runs:number;pending:number;deletedBytes:number}

const size=(n:number)=>n>=1048576?(n/1048576).toFixed(2)+' MiB':n.toLocaleString()+' B'

export function Retention({source}:{source:string}){
 const [saved,setSaved]=useState<Policy>()
 const [draft,setDraft]=useState<Policy>()
 const [plan,setPlan]=useState<Plan>()
 const [busy,setBusy]=useState(false)
 const [message,setMessage]=useState('')
 const [error,setError]=useState('')
 const base='/api/admin/retention/'+source
 async function request<T>(route:string,body?:unknown):Promise<T>{
  const res=await apiFetch(base+route,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'})
  if(!res.ok)throw Error(res.status===409?'정책이나 정리 대상이 바뀌었습니다. 다시 불러와 확인하세요.':'보존 정책을 처리할 수 없습니다.')
  return res.json()
 }
 async function work(action:()=>Promise<void>){
  setBusy(true);setError('');setMessage('')
  try{await action()}catch(e){setError(e instanceof Error?e.message:'처리에 실패했습니다.');setPlan(undefined)}
  finally{setBusy(false)}
 }
 function load(){
  work(async()=>{
   const current=await request<Policy>('')
   setSaved(current);setDraft(current);setPlan(undefined)
  })
 }
 useEffect(()=>{load()},[source])
 function edit(change:Partial<Policy>){
  if(!draft)return
  setDraft({...draft,...change});setPlan(undefined);setMessage('');setError('')
 }
 const dirty=draft&&saved&&(draft.logDays!==saved.logDays||draft.artifactDays!==saved.artifactDays||
  draft.keepLast!==saved.keepLast||draft.enabled!==saved.enabled)
 function save(){
  if(!plan||!confirm(source+' 보존 정책을 저장할까요? '+(plan.policy.enabled?'매시간 만료된 파일을 자동으로 삭제합니다.':'자동 정리는 꺼집니다.')))return
  work(async()=>{
   const current=await request<Policy>('/save',{policy:plan.policy,token:plan.token})
   setDraft(current);setSaved(current);setPlan(undefined);setMessage('정책을 저장했습니다.')
  })
 }
 function run(){
  if(!plan||dirty||!confirm(source+' 실행 '+plan.items.length+'건의 대상 파일을 삭제할까요? 이 작업은 되돌릴 수 없습니다.'))return
  work(async()=>{
   const result=await request<Result>('/run',{token:plan.token})
   setPlan(undefined)
   setMessage(result.runs+'건 처리 · '+size(result.deletedBytes)+' 삭제 · 재시도 대기 '+result.pending+'건')
  })
 }
 return <section className="retention">
  <div className="line">
   <h2>파일 보존 · {source}</h2>
   {saved&&<span className={'badge '+(saved.enabled?'SUCCEEDED':'WAITING')}>자동 정리 {saved.enabled?'켜짐':'꺼짐'}</span>}
  </div>
  <small>0일은 무기한 보존입니다. 최근 종료 로그와 성공 산출물은 각각 지정한 건수만큼 보호합니다. 실행 이력과 단계 정보는 유지합니다.</small>
  {draft&&<form onSubmit={e=>{e.preventDefault();work(async()=>setPlan(await request<Plan>('/preview',draft)))}}>
   <label>로그 보존일<input type="number" min={0} max={3650} required disabled={busy} value={Number.isNaN(draft.logDays)?'':draft.logDays} onChange={e=>edit({logDays:e.target.valueAsNumber})}/></label>
   <label>산출물 보존일<input type="number" min={0} max={3650} required disabled={busy} value={Number.isNaN(draft.artifactDays)?'':draft.artifactDays} onChange={e=>edit({artifactDays:e.target.valueAsNumber})}/></label>
   <label>최근 보호 건수<input type="number" min={1} max={1000} required disabled={busy} value={Number.isNaN(draft.keepLast)?'':draft.keepLast} onChange={e=>edit({keepLast:e.target.valueAsNumber})}/></label>
   <label>자동 정리<select disabled={busy} value={draft.enabled?'on':'off'} onChange={e=>edit({enabled:e.target.value==='on'})}>
    <option value="off">꺼짐</option><option value="on">매시간</option>
   </select></label>
   <button disabled={busy||draft.enabled&&draft.logDays+draft.artifactDays===0}><Search/>정리 대상 미리보기</button>
  </form>}
  {plan&&<div className="retentionPlan">
   <div className="line">
    <strong>실행 {plan.items.length}건 · 예상 {size(plan.bytes)}</strong>
    {dirty?<button className="primary" disabled={busy} onClick={save}><Archive/>정책 저장</button>:
     <button disabled={busy||!plan.items.length} onClick={run}><Trash2/>지금 정리</button>}
   </div>
   {plan.more&&<small>가장 오래된 대상부터 한 번에 최대 100건을 처리합니다. 이후 남은 대상은 다시 확인하세요.</small>}
   {plan.items.length>0&&<div className="scroll"><table>
    <thead><tr><th>실행</th><th>정리 대상</th><th>예상 용량</th></tr></thead>
    <tbody>{plan.items.map(i=><tr key={i.id}><td>#{i.id}</td>
     <td>{[i.log&&'로그',i.artifact&&'산출물'].filter(Boolean).join(' · ')}</td>
     <td>{i.blocked?'경로 확인 필요':size(i.bytes)}</td></tr>)}</tbody>
   </table></div>}
  </div>}
  {message&&<p role="status">{message}</p>}
  {error&&<p role="alert">{error} <button disabled={busy} onClick={load}>다시 불러오기</button></p>}
 </section>
}
