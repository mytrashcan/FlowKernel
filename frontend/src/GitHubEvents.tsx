import {useEffect,useState} from 'react'
import {apiFetch} from './access'
import {GitPullRequest,GitCommitHorizontal} from 'lucide-react'

interface Delivery {
 id:number;received_at:string;branch:string;revision:string;pr_number:number|null
 state:string;run_id:number|null;reported:string|null;report_attempts:number
}
const state:Record<string,string>={
 RECEIVED:'커밋 확인 대기',STALE:'브랜치 변경 · 건너뜀',DISABLED:'규칙 비활성',FETCH_FAILED:'커밋 확인 실패',
 SUBMITTED:'빌드 등록',QUEUED:'상태 동기화 중',REPORTED:'상태 전송 완료',REPORT_FAILED:'상태 전송 실패',SUPERSEDED:'이후 실행으로 대체'
}

export function GitHubEvents({source,runs,select}:{source:string;runs:number[];select:(id:number)=>void}){
 const [items,setItems]=useState<Delivery[]>([])
 const [failed,setFailed]=useState(false)
 useEffect(()=>{
  let closed=false,timer:number
  async function load(){
   try{
    const res=await apiFetch('/api/builds/github/events?source='+encodeURIComponent(source))
    if(!res.ok)throw Error()
    const data=await res.json()
    if(!closed){setItems(data);setFailed(false)}
   }catch{if(!closed)setFailed(true)}
   finally{if(!closed)timer=window.setTimeout(load,10000)}
  }
  load()
  return ()=>{closed=true;clearTimeout(timer)}
 },[source])
 if(failed)return <p role="alert">GitHub 이벤트를 불러오지 못했습니다.</p>
 if(!items.length)return null
 return <details className="githubEvents">
  <summary>GitHub 이벤트 · 최근 {items.length}건</summary>
  {items.map(item=><div className="line" key={item.id}>
   {item.pr_number?<GitPullRequest size={15}/>:<GitCommitHorizontal size={15}/>}
   <strong>{item.pr_number?'PR #'+item.pr_number:'Push'} · {item.branch}</strong>
   <code title={item.revision}>{item.revision.slice(0,10)}</code>
   <small>{new Date(item.received_at).toLocaleString('ko-KR')}</small>
   <span>{state[item.state]}{item.reported&&' · '+item.reported}</span>
   {item.run_id!==null&&(runs.includes(item.run_id)?
    <button onClick={()=>select(item.run_id!)}>빌드 #{item.run_id}</button>:<small>빌드 #{item.run_id}</small>)}
  </div>)}
 </details>
}
