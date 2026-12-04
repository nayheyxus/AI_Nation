/* North Star topology: presentation of accepted evidence, never inferred traffic.
   Separate from backend behavior and the existing mood derivations. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.NorthStar=api;})(typeof self!=='undefined'?self:this,function(){
  const terminal=new Set(['COMPLETE','FAILED','INTERRUPTED','CANCELLED']);
  const live=j=>!!j&&!terminal.has(j.state);
  const lastStage=j=>((j?.stages||[]).slice(-1)[0]?.stage)||j?.state||'';
  function eligible(n,distributed=false){return !!n&&n.enabled!==false&&['ONLINE','DEGRADED'].includes(n.state)
    &&(distributed||!['STOPPED','ERROR','STARTING','LOADING'].includes(n.reins?.engine_state));}
  function deriveField({nodes=[],job=null,sb=null,sbJob=null,rpc=null,apiOk=true}={}){
    const byId=new Map(nodes.map(n=>[n.id,n]));
    const result={kind:'branch',state:'IDLE',participants:[],flow:[],closed:false,jobId:'',stage:'',eventKey:'',progress:null,reason:'',annotations:{},text:'IDLE · no active request',faults:nodes.filter(n=>n.state==='OFFLINE'||n.reins?.engine_state==='ERROR').map(n=>n.id)};
    if(!apiOk){return {...result,state:'UNAVAILABLE',text:'EVIDENCE UNAVAILABLE · no current route asserted'};}
    const routed=live(job)&&job.mode!=='SUPERBRAIN';
    if(!routed&&sb&&['ASSEMBLING','INCOMPLETE','READY','THINKING'].includes(sb.state)){
      result.kind='circuit';result.state=sb.state;
      const absent=new Set(sb.assembly?.absent||[]),minds=new Map((sb.minds||[]).map(m=>[m.id,m]));
      const stopped=new Set((rpc?.sidecars||[]).filter(s=>s.reachability==='UNREACHABLE'||['STOPPED','ERROR','FOREIGN_OWNER'].includes(s.lifecycle?.state)).map(s=>s.node||s.id));
      const request=live(sbJob)?sbJob:live(job)&&job.mode==='SUPERBRAIN'?job:null;
      // Session allocation is useful only while the same current inference is
      // live; completed request metadata must never resurrect a stopped model.
      const rows=sb.placement?.rows||request?.superbrain_session?.per_device_allocation||[];
      const valid=rows.filter(r=>r&&Number(r.layer_count)>0&&r.resident!==false&&!absent.has(r.id)&&!stopped.has(r.id)
        &&minds.get(r.id)?.present===true&&eligible(byId.get(r.id),true)
        &&(r.resident===true||['READY','THINKING'].includes(sb.state)));
      result.participants=[...new Set(valid.map(r=>r.id))];
      for(const r of valid)result.annotations[r.id]=`${r.layer_count} layers${r.layers_label?' · '+r.layers_label:''}${r.backend?' · '+r.backend:''}`;
      result.closed=['READY','THINKING'].includes(sb.state)&&result.participants.length>=2
        &&Number(sb.assembly?.required)>0&&result.participants.length>=Number(sb.assembly.required)&&absent.size===0;
      result.flow=sb.state==='THINKING'?result.participants:[];
      result.jobId=request?.id||sb.session_id||'';result.stage=sb.state;
      result.eventKey=[result.jobId,sb.state,request?.stages?.length||0].join('/');
      result.progress=request?.stream_metrics?.streamed_chunk_count??null;
      result.text=`SUPERBRAIN ${sb.state} · ${result.closed?'CLOSED CIRCUIT':'OPEN CIRCUIT'} · ${result.participants.length} confirmed layer holder${result.participants.length===1?'':'s'}${result.participants.length?' · '+result.participants.join(' ↔ '):''}${absent.size?' · absent: '+[...absent].join(', '):''}`;
      return result;
    }
    if(!job){if(sb?.state==='ERROR')return {...result,state:'FAULT',text:'SUPERBRAIN ERROR · no active circuit asserted'};return result;}
    result.jobId=job.id||'';result.stage=lastStage(job);result.reason=job.route_reason||'';
    result.eventKey=[result.jobId,result.stage,job.stages?.length||0].join('/');
    result.progress=job.stream_metrics?.streamed_chunk_count??null;
    if(terminal.has(job.state)){return {...result,state:job.state,text:`${job.state} · no active route${job.error?' · '+job.error:''}`};}
    result.state=result.stage||'RUNNING';
    const stage=result.stage;
    if(['RECEIVED','ROUTING','WAKING','RESTORING'].includes(stage)){
      result.text=`${job.mode} · ${stage} · no inference flow confirmed${job.selected_node?' · selected '+job.selected_node:''}`;return result;
    }
    let ids=[],flow=[];
    if(job.mode==='FULL_COUNCIL'||job.selected_node==='FULL_COUNCIL'){
      // coordinator.run explicitly does not emit per-worker progress. Online is
      // availability, not proof that a worker received this particular request.
      result.text='FULL COUNCIL · running · per-worker participation unavailable';return result;
    }
    if(job.mode==='QUALITY'){
      const q=job.quality_stage_status||{},primary=job.selected_primary;
      if(primary&&['CALLING_WORKER','WORKER_COMPLETE','CRITIQUE','SYNTHESIZING','STREAMING'].includes(stage))ids.push(primary);
      if(stage==='CALLING_WORKER'&&primary)flow.push(primary);
      if(job.critic_node&&['CRITIQUING','COMPLETE'].includes(q.critique)){ids.push(job.critic_node);if(q.critique==='CRITIQUING')flow.push(job.critic_node);}
      if(q.synthesis==='SYNTHESIZING'||stage==='SYNTHESIZING'){ids.push('X1');flow=['X1'];}
    }else if(stage==='CALLING_WORKER'||stage==='STREAMING'||job.stream_status==='STREAMING'){
      const id=job.mode==='X1_ONLY'?'X1':job.selected_node;
      if(id&&byId.has(id)){ids=[id];flow=[id];}
    }
    result.participants=[...new Set(ids)].filter(id=>eligible(byId.get(id)));
    result.flow=[...new Set(flow)].filter(id=>result.participants.includes(id));
    result.text=`${job.mode||'REQUEST'} · ${result.participants.length?'PROMPT → '+result.participants.join(' → '):'no active participant confirmed'} · ${stage}${job.fallback_used?' · FALLBACK from '+job.preferred_node:''}${result.reason?' · '+result.reason:''}`;
    return result;
  }
  function motionPlan(previous,next,{enabled=true,reduced=false,circuit=false}={}){
    const empty={enter:[],release:[],pulse:[]};
    if(!previous||!enabled||reduced)return empty;
    if(!circuit&&(previous.kind==='circuit'||next.kind==='circuit'))return empty;
    const changedKind=previous.kind!==next.kind;
    const enter=next.participants.filter(id=>changedKind||!previous.participants.includes(id));
    const release=previous.participants.filter(id=>changedKind||!next.participants.includes(id));
    const observed=previous.eventKey!==next.eventKey||
      (Number.isFinite(next.progress)&&Number.isFinite(previous.progress)&&next.progress>previous.progress);
    const pulse=observed?next.flow.filter(id=>!enter.includes(id)).slice(0,1):[];
    return {enter,release,pulse};
  }
  function circuitFlow(field){return field.kind==='circuit'&&field.state==='THINKING'&&field.closed&&field.flow.length>=2;}
  return {deriveField,eligible,live,motionPlan,circuitFlow};
});
