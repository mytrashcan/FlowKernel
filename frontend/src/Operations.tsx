import {useEffect,useState} from 'react'
import {apiFetch} from './access'
import './operations.css'

interface Bucket {end_at:string;succeeded:number;failed:number}
interface Snapshot {
 recordedAt:string
 queue:{ready:number;delayed:number;blocked:number;running:number;oldest_seconds:number}
 workers:{registered:number;online:number}
 hour:{completed:number;succeeded:number;failed:number;run_p95_ms:number|null;wait_p95_ms:number|null}
 buckets:Bucket[]
}
const clock=(iso:string)=>new Date(iso).toLocaleTimeString('sv-SE',{timeZone:'Asia/Seoul'})
function duration(value:number|null){
 if(value==null)return '—'
 return value>=1000?(value/1000).toFixed(2)+'초':Math.round(value)+' ms'
}

export function Operations(){
 const [sample,setSample]=useState<Snapshot>()
 const [failed,setFailed]=useState(false)
 const [selected,select]=useState(11)
 useEffect(()=>{
  let closed=false,timer:number
  async function load(){
   try{
    const response=await apiFetch('/api/operations',{cache:'no-store'})
    if(!response.ok)throw Error()
    const snapshot=await response.json()
    if(!closed){setSample(snapshot);setFailed(false)}
   }catch{if(!closed)setFailed(true)}
   finally{if(!closed)timer=window.setTimeout(load,5000)}
  }
  load()
  return ()=>{closed=true;clearTimeout(timer)}
 },[])
 if(!sample)return <div className="empty">{failed?'운영 지표를 불러올 수 없습니다.':'운영 통계 집계 중…'}</div>
 const {queue,workers,hour,buckets}=sample
 const peak=Math.max(1,...buckets.map(b=>b.succeeded+b.failed))
 const current=buckets[selected]
 const stats=[
  ['종료한 시도',hour.completed+'건'],['성공률',hour.completed?(hour.succeeded*100/hour.completed).toFixed(1)+'%':'—'],
  ['대기 시간 P95',duration(hour.wait_p95_ms)],['실행 시간 P95',duration(hour.run_p95_ms)]
 ]
 return <div className="ops">
  <div className="line"><h2>운영 지표</h2><small>서울 {clock(sample.recordedAt)} 기준 · 5초마다 갱신</small></div>
  {failed&&<p role="alert">갱신에 실패해 마지막으로 수집한 값을 표시합니다.</p>}
  {workers.online===0&&<p role="alert">연결된 워커가 없어 대기 작업을 시작할 수 없습니다.</p>}
  {queue.oldest_seconds>60&&<p role="alert">실행 가능한 작업이 1분 넘게 대기하고 있습니다.</p>}
  <div className="opsLayout">
   <div>
    <h3>최근 60분</h3>
    <div className="opsStats">{stats.map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div>
    <div className="line"><h3>5분별 처리 건수</h3><small><i/>성공 {hour.succeeded}　<i className="failKey"/>실패·초과·중단 {hour.failed}</small></div>
    <div className="histogram" aria-label="종료 시각별 처리 건수">
     {buckets.map((b,i)=><button key={i} aria-label={clock(b.end_at)+'까지 성공 '+b.succeeded+'건, 실패 '+b.failed+'건'} aria-pressed={i===selected} onClick={()=>select(i)}>
      <span>{b.succeeded+b.failed}</span>
      <div className="barArea">
       <div className="failBar" style={{height:b.failed*100/peak+'%'}}/>
       <div className="okBar" style={{height:b.succeeded*100/peak+'%'}}/>
      </div>
      <small>{clock(b.end_at).slice(0,5)}</small>
     </button>)}
    </div>
    <p className="bucketInfo">{clock(current.end_at)}까지 5분간 성공 {current.succeeded}건 · 실패 및 중단 {current.failed}건</p>
   </div>
   <aside>
    <h3>전체 대기열</h3>
    {Object.entries({'실행 가능':queue.ready,'재시도 대기':queue.delayed,'선행 단계 대기':queue.blocked,'실행 중':queue.running,'최장 대기':duration(queue.oldest_seconds*1000),'연결 워커':workers.online+' / '+workers.registered}).map(([label,n])=>
     <div key={label} className="line"><span>{label}</span><strong>{n}</strong></div>)}
   </aside>
  </div>
  <small>재시도는 별도 시도로 집계합니다. 취소와 건너뛴 단계는 제외합니다. P95는 측정값의 95%가 이 값 이하라는 뜻입니다.</small>
 </div>
}
