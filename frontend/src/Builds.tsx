import {apiFetch} from './access'
import {useEffect,useState} from 'react'
import {Download,GitCommitHorizontal,Play,Terminal} from 'lucide-react'
import './builds.css'

interface Build {
 run_id:number;revision:string;sha256:string|null;artifact_size:number|null
 status:string;created_at:string;worker_name:string|null;elapsed_ms:number|null
 output:string;webhook:boolean
}

async function get<T>(path:string):Promise<T>{
 const response=await apiFetch('/api/builds'+path,{cache:'no-store'})
 if(!response.ok)throw new Error('빌드 정보를 가져오지 못했습니다.')
 return response.json()
}

export function Builds({labels,writable}:{labels:Record<string,string>;writable:boolean}){
 const [revision,setRevision]=useState('')
 const [items,setItems]=useState<Build[]>([])
 const [selected,select]=useState<number>()
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 const [log,setLog]=useState('')
 const [reconnecting,setReconnecting]=useState(false)
 const active=items.find(item=>item.run_id===selected)??items[0]
 const id=active?.run_id
 useEffect(()=>{
  let closed=false,timer:number
  async function poll(){
   try{
    const list=await get<Build[]>('')
    if(!closed)setItems(list)
   }catch{if(!closed)setError('빌드 이력을 갱신할 수 없습니다.')}
   finally{if(!closed)timer=window.setTimeout(poll,1300)}
  }
  get<{revision:string}>('/source').then(s=>{if(!closed)setRevision(s.revision)})
   .catch(()=>{if(!closed)setError('로컬 main 브랜치를 확인할 수 없습니다.')})
  poll()
  return ()=>{closed=true;clearTimeout(timer)}
 },[])
 useEffect(()=>{
  setLog('');setReconnecting(false)
  if(!id)return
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
 },[id])
 async function submit(){
  setBusy(true);setError('')
  try{
   const res=await apiFetch('/api/builds',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision})})
   if(res.status===409){
    setRevision((await get<{revision:string}>('/source')).revision)
    throw Error('main이 변경됐습니다. 새 커밋을 확인하고 다시 실행하세요.')
   }
   if(!res.ok)throw Error('빌드 시작 실패 · '+res.status)
   const next=await res.json()
   select(next.id)
   setItems(await get<Build[]>(''))
  }catch(e){setError(e instanceof Error?e.message:'요청 실패')}
  finally{setBusy(false)}
 }
 return <div className="builds">
  <div className="line">
   <div><h2>Go 워커 빌드</h2><small>로컬 Git · main · Linux ARM64</small></div>
   <code title={revision}><GitCommitHorizontal size={17}/>{revision.slice(0,10)}</code>
   <button className="primary" onClick={submit} disabled={!writable||!revision||busy}><Play/>테스트 및 빌드</button>
  </div>
  {error&&<p role="alert">{error}</p>}
  {!active?<div className="empty">빌드를 시작하면 테스트 로그와 결과물이 여기에 표시됩니다.</div>:
  <div className="buildLayout">
   <aside aria-label="빌드 이력">{items.map(b=><button key={b.run_id} aria-pressed={id===b.run_id} onClick={()=>select(b.run_id)}>
    <div className="line"><strong>#{b.run_id}</strong><span className={'badge '+b.status}>{labels[b.status]}</span></div>
    <small>{b.revision.slice(0,8)} · {b.webhook?'GitHub':'수동'}</small>
    <small>{new Date(b.created_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})}</small>
   </button>)}</aside>
   <div className="buildDetail">
    <div className="line"><strong><Terminal size={16}/> #{id} · {active.worker_name??'배정 대기'}</strong>
     <small>{reconnecting?'로그 재연결 중':active.elapsed_ms==null?labels[active.status]:active.elapsed_ms+' ms'}</small></div>
    <pre tabIndex={0} aria-label="빌드 로그">{log||'출력 대기 중'}</pre>
    <p>{active.output}</p>
    <small>Git SHA · {active.revision}</small>
    {active.sha256&&active.status==='SUCCEEDED'&&<>
     <small>SHA-256 · {active.sha256}</small>
     <a className="download" href={'/api/builds/'+id+'/artifact'} download><Download size={16}/> 워커 다운로드 · {((active.artifact_size??0)/1048576).toFixed(1)} MiB</a>
    </>}
   </div>
  </div>}
 </div>
}
