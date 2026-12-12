import {useEffect,useRef,useState, type FormEvent} from 'react'
import {createRoot} from 'react-dom/client'
import {ChartColumn, Shield, Hammer, GitBranch, Activity, Layers, CalendarClock, Plus, Clock, CircleCheck, CircleAlert, X, ArrowRight, ChevronRight, Pause, Play, Trash2, RefreshCw} from 'lucide-react'
import './styles.css'
import {Operations} from './Operations'
import {Access,Admin,roles,apiFetch,type Identity} from './access'
import {Builds} from './Builds'
import {Pipelines} from './Pipelines'

const jobs:Record<string,string>={'worker-ci':'저장소 빌드',inventory:'시스템 정보 수집',success:'정상 처리 샘플',failure:'오류 처리 샘플',slow:'시간 초과 샘플'}
const labels:Record<string,string>={SKIPPED:'건너뜀',WAITING:'선행 대기',QUEUED:'대기 중',RUNNING:'실행 중',SUCCEEDED:'성공',FAILED:'실패',TIMED_OUT:'시간 초과',CANCELLED:'취소',INTERRUPTED:'중단'}
const priorities=['낮음','보통','높음']
interface Worker {name:string;platform:string;online:boolean;last_seen:string;active_id:number|null}
interface Job {id:number;job:string;priority:number;retries:number}
interface Run extends Job {
 project_writable:boolean
 pipeline_id:number|null;step_name:string|null;status:string;attempt:number;retry_of:number|null;schedule_id:number|null;output:string
 started_at:string|null;finished_at:string|null;available_at:string;created_at:string
 worker_name:string|null;elapsed_ms:number|null;exit_code:number|null
}
interface Schedule extends Job {cron:string;next_at:string|null}
const date=(value:string|null)=>value?new Date(value).toLocaleString('sv-SE',{timeZone:'Asia/Seoul'}):'—'
const duration=(r:Run)=>r.elapsed_ms==null?'—':r.elapsed_ms+' ms'
const badge=(r:Run)=><span className={'badge '+r.status}>{labels[r.status]}</span>

async function read<T>(path:string):Promise<T>{
 const res=await apiFetch('/api/'+path,{cache:'no-store'})
 if(!res.ok)throw Error(String(res.status))
 return res.json()
}

function App({identity,logout}:{identity:Identity;logout:()=>void}){
 const writable=identity.role!=='VIEWER'
 const [workers,setWorkers]=useState<Worker[]>([])
 const [runs,setRuns]=useState<Run[]>([])
 const [schedules,setSchedules]=useState<Schedule[]>([])
 const [tab,setTab]=useState<'runs'|'schedules'|'pipelines'|'builds'|'admin'|'operations'>('runs')
 const [filter,setFilter]=useState('')
 const [connected,connect]=useState<boolean|null>(null)
 const [error,fail]=useState('')
 const [busy,setBusy]=useState(false)
 const [recurring,repeat]=useState(false)
 const [selected,select]=useState<number|null>(null)
 const dialog=useRef<HTMLDialogElement>(null)
 const seq=useRef(0)
 const detail=runs.find(r=>r.id===selected)
 async function refresh(){
  const key=++seq.current
  try{
   const [w,r,s]=await Promise.all([read<Worker[]>('workers'),read<Run[]>('runs'),read<Schedule[]>('schedules')])
   if(key!==seq.current)return
   setWorkers(w);setRuns(r);setSchedules(s);connect(true)
  }catch{if(key===seq.current)connect(false)}
 }
 useEffect(()=>{refresh();const timer=setInterval(refresh,1500);return ()=>clearInterval(timer)},[])
 async function send(path:string,done?:()=>void){
  if(busy)return
  setBusy(true);fail('')
  try{
   const res=await apiFetch('/api/'+path,{method:'POST'})
   if(!res.ok)throw Error(res.status===409?'이미 대기 상태를 벗어난 작업입니다.':res.status===400?'작업 설정과 Cron 표현식을 확인하세요.':'요청 실패 · '+res.status)
   done?.()
  }catch(e){fail(e instanceof Error?e.message:'서버 연결 실패')}
  finally{setBusy(false);refresh()}
 }
 function register(e:FormEvent<HTMLFormElement>){
  e.preventDefault()
  const params=new URLSearchParams()
  new FormData(e.currentTarget).forEach((value,key)=>params.set(key,String(value)))
  const target=recurring?'schedules':'runs'
  send(target+'?'+params,()=>{setTab(target);setFilter('');dialog.current?.close()})
 }
 function open(id:number|null){
  fail('');select(id);repeat(tab==='schedules');dialog.current?.showModal()
 }
 const cards=[
  {label:'대기 중',icon:Clock,states:['QUEUED'],color:'amber'},
  {label:'실행 중',icon:Activity,states:['RUNNING'],color:'blue'},
  {label:'성공',icon:CircleCheck,states:['SUCCEEDED'],color:'green'},
  {label:'실패 · 초과 · 중단',icon:CircleAlert,states:['FAILED','TIMED_OUT','INTERRUPTED'],color:'red'}
 ]
 const visible=runs.filter(r=>!filter||r.status===filter)
 return <>
 <header><nav><Layers size={26}/>FlowKernel<span className="env">{identity.environment}</span><small className={connected?'online':''}>{connected===null?'연결 중':connected?'● 연결됨':'연결 끊김'}</small><span className="identity">{identity.username} · {roles[identity.role]}</span><button onClick={logout}>로그아웃</button></nav></header>
 <main>
 <div className="line hero"><div><h1>작업 관리</h1><small>최근 실행 100건 기준 · 서울 시간</small></div>
 <button className="primary" disabled={!writable} onClick={()=>open(null)}><Plus/>작업 등록</button></div>
 <div className="cards">{cards.map(c=><article key={c.label}><span className={c.color}><c.icon/></span><div>{c.label}<b>{runs.filter(r=>c.states.includes(r.status)).length}</b></div></article>)}</div>
 <div className="nodes" aria-label="워커 현황">
 <strong>워커 {workers.filter(w=>w.online).length}/{workers.length}</strong>
 {workers.map(w=><div key={w.name} className="node" title={'마지막 연결 '+date(w.last_seen)}>
 <i className={w.online?'alive':''}/><b>{w.name}</b><small>{w.platform}</small>
 <span>{!w.online?'연결 끊김':w.active_id?'실행 #'+w.active_id:'대기'}</span>
 </div>)}
 </div>
 {error&&!dialog.current?.open&&<p role="alert">{error}</p>}
 <section>
 <div className="line tabs">
 <button aria-pressed={tab==='runs'} onClick={()=>setTab('runs')}><Activity/>실행 이력</button>
 <button aria-pressed={tab==='schedules'} onClick={()=>setTab('schedules')}><CalendarClock/>예약 관리 ({schedules.length})</button>
 <button aria-pressed={tab==='pipelines'} onClick={()=>setTab('pipelines')}><GitBranch/>파이프라인</button>
 <button aria-pressed={tab==='builds'} onClick={()=>setTab('builds')}><Hammer/>빌드</button>
 <button aria-pressed={tab==='operations'} onClick={()=>setTab('operations')}><ChartColumn/>운영 지표</button>
 {identity.role==='ADMIN'&&<button aria-pressed={tab==='admin'} onClick={()=>setTab('admin')}><Shield/>관리</button>}
 {tab==='runs'&&<select aria-label="상태 필터" value={filter} onChange={e=>setFilter(e.target.value)}><option value="">전체 상태</option>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>}
 </div>
 {tab==='operations'?<Operations/>:tab==='admin'&&identity.role==='ADMIN'?<Admin username={identity.username}/>:tab==='builds'?<Builds labels={labels} writable={writable}/>:tab==='pipelines'?<Pipelines labels={labels} writable={writable}/>:<><div className="scroll">{tab==='runs'?<table>
 <thead><tr>{['실행 ID','작업','상태','우선순위','시도','등록 시각','소요 시간',''].map(h=><th key={h}>{h}</th>)}</tr></thead>
 <tbody>{visible.map(r=><tr key={r.id}>
 <td>#{r.id}</td><td><strong>{jobs[r.job]}</strong>{r.pipeline_id&&<small>#{r.pipeline_id} · {r.step_name}</small>}{r.schedule_id&&<small>예약 #{r.schedule_id}</small>}{r.retry_of&&<small>#{r.retry_of} 재시도</small>}</td>
 <td>{badge(r)}<small>{r.worker_name}</small></td><td>{priorities[r.priority]}</td><td>{r.attempt}/{r.retries+1}</td><td>{date(r.created_at).slice(5)}</td><td>{duration(r)}</td>
 <td><button onClick={()=>open(r.id)}>상세<ChevronRight/></button></td></tr>)}</tbody>
 </table>:<table>
 <thead><tr>{['예약 ID','작업','Cron','우선순위','재시도','다음 실행','관리'].map(h=><th key={h}>{h}</th>)}</tr></thead>
 <tbody>{schedules.map(s=>{
 const act=(name:string)=>send('schedules/'+s.id+'/'+name)
 return <tr key={s.id}><td>#{s.id}</td><td>{jobs[s.job]}</td><td><code>{s.cron}</code></td><td>{priorities[s.priority]}</td><td>{s.retries}회</td>
 <td>{s.next_at?date(s.next_at):'일시 정지'}</td><td><div className="line"><button disabled={!writable||busy} onClick={()=>act(s.next_at?'pause':'resume')}>{s.next_at?<><Pause/>정지</>:<><Play/>재개</>}</button>
 <button aria-label={'예약 '+s.id+' 삭제'} disabled={!writable||busy} onClick={()=>{if(confirm('예약을 삭제할까요? 이미 등록된 실행은 유지됩니다.'))act('remove')}}><Trash2/></button></div></td></tr>
 })}</tbody></table>}</div>
 {!(tab==='runs'?visible:schedules).length&&<div className="empty">{connected===false?'서버 연결을 확인하세요.':tab==='runs'?'표시할 실행 이력이 없습니다.':'등록된 예약이 없습니다.'}</div>}
 </>}</section>
 </main>
 <dialog ref={dialog} onClose={()=>{select(null);fail('')}}>
 <div className="line"><h2>{selected?'실행 #'+selected:'작업 등록'}</h2><button aria-label="닫기" onClick={()=>dialog.current?.close()}><X/></button></div>
 {selected?detail?<><h3>{jobs[detail.job]} {badge(detail)}</h3>
 <dl>{Object.entries({'담당 워커':detail.worker_name??'—','등록':date(detail.created_at),'실행 가능':date(detail.available_at),'시작':date(detail.started_at),'종료':date(detail.finished_at),'종료 코드':detail.exit_code??'—','소요 시간':duration(detail)}).map(([k,v])=><div className="line" key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
 <pre>{detail.output||'출력 없음'}</pre>
 {detail.status==='QUEUED'?<button disabled={!writable||!detail.project_writable||busy} onClick={()=>send('runs/'+selected+'/cancel',()=>dialog.current?.close())}>대기 취소</button>:!detail.pipeline_id&&detail.job!=='worker-ci'&&detail.status!=='RUNNING'&&<button disabled={!writable||busy} onClick={()=>send('runs?job='+detail.job+'&priority='+detail.priority+'&retries='+detail.retries,()=>{setFilter('');dialog.current?.close()})}><RefreshCw/>같은 설정으로 실행</button>}</>:<p>최근 100건에서 벗어난 실행입니다.</p>:
 <form onSubmit={register}>
 <label>작업<select name="job">{Object.entries(jobs).filter(([k])=>k!=='worker-ci').map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
 <label>실행 방식<select value={recurring?'schedule':'now'} onChange={e=>repeat(e.target.value==='schedule')}><option value="now">즉시 등록</option><option value="schedule">반복 예약</option></select></label>
 {recurring&&<label>Cron 표현식 · Asia/Seoul<input name="cron" required defaultValue="0 0 9 * * *" maxLength={100}/><small>초 분 시 일 월 요일 · 기본값은 매일 오전 9시</small></label>}
 <div className="line"><label>우선순위<select name="priority" defaultValue="1">{priorities.map((v,i)=><option key={i} value={i}>{v}</option>)}</select></label>
 <label>자동 재시도<select name="retries">{[0,1,2,3].map(n=><option key={n} value={n}>{n}회</option>)}</select></label></div>
 <button className="primary" disabled={!writable||busy}>{recurring?'예약 생성':'대기열에 추가'}<ArrowRight/></button>
 </form>}
 {error&&<p role="alert">{error}</p>}
 </dialog>
 </>
}
createRoot(document.getElementById('root')!).render(<Access>{(identity,logout)=><App identity={identity} logout={logout}/>}</Access>)
