'use client';
import {Fragment,useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {getMdpRosterPage,supabase} from '../lib/supabase';
import {notifyMdpReportChanged} from '../lib/mdp-report-events';
import {clampPage,pageCount,votingStatusLabel,type MDPVotingResident} from '../lib/mdp-voting-utils';
import type {Resident} from '../lib/types';
import {ResidentCard,ResidentFields} from '../shared/ResidentCard';
import TaskState from '../shared/TaskState';
import MDPTurnoutOverview from './MDPTurnoutOverview';

type VotingDay={id:string;name:string;voting_date:string;active:boolean};
const pageSize=30;

export default function MDPVotingDaysContent(){
 const [days,setDays]=useState<VotingDay[]>([]),[dayId,setDayId]=useState(''),[rows,setRows]=useState<(MDPVotingResident&{pdf_serial?:number})[]>([]),[count,setCount]=useState(0),[page,setPage]=useState(1),[query,setQuery]=useState(''),[serial,setSerial]=useState('');
 const [summaryRefresh,setSummaryRefresh]=useState(0);
 const requestId=useRef(0);
 const [statusFilter,setStatusFilter]=useState<'all'|'voted'|'remaining'|'will-vote'>('all');
 const [viewMode,setViewMode]=useState<'grid'|'house'>('grid');
 const [searchDraft,setSearchDraft]=useState('');
 const [exporting,setExporting]=useState(false);
 const [printing,setPrinting]=useState(false);
 const [role,setRole]=useState(''),[name,setName]=useState(''),[date,setDate]=useState(''),[loading,setLoading]=useState(true),[savingId,setSavingId]=useState<number|null>(null),[error,setError]=useState(''),[message,setMessage]=useState('');
 useEffect(()=>{if(new URLSearchParams(window.location.search).get('status')==='pending')setStatusFilter('remaining')},[]);
 const canManage=['admin','supervisor'].includes(role),canRecord=['admin','supervisor','election_operator'].includes(role);
 useEffect(()=>{let active=true;(async()=>{try{const [{data:{session},error:sessionError},{data:dayRows,error:dayError}]=await Promise.all([supabase.auth.getSession(),supabase.from('voting_days').select('id,name,voting_date,active').order('voting_date')]);if(sessionError)throw sessionError;if(dayError)throw dayError;const user=session?.user;if(!user)throw new Error('Sign in to view voting days.');const {data:membership,error:roleError}=await supabase.from('user_roles').select('role,active').eq('user_id',user.id).maybeSingle();if(roleError)throw roleError;if(!membership?.active)throw new Error('Active staff access is required.');if(active){setRole(membership.role);const available=(dayRows||[]) as VotingDay[];setDays(available);const activeDays=available.filter(day=>day.active);setDayId(current=>activeDays.some(day=>day.id===current)?current:activeDays[0]?.id||'')}}catch(e){if(active)setError(e instanceof Error?e.message:e&&typeof e==='object'&&'message'in e&&typeof e.message==='string'?e.message:'Unable to load voting days')}finally{if(active)setLoading(false)}})();return()=>{active=false}},[]);
 const load=useCallback(async()=>{if(!dayId)return;const request=++requestId.current;setLoading(true);setError('');try{let result:{rows:Resident[];count:number};
 if(serial.trim()){
  const number=Number(serial);
  if(!Number.isInteger(number)||number<1||number>540)result={rows:[],count:0};
  else{
   const {data:linked,error:linkedError}=await supabase.rpc('mdp_resident_for_pdf_serial',{p_serial:number});
   if(linkedError)throw linkedError;
   if(linked==null)result={rows:[],count:0};
   else{
    const {data:resident,error:residentError}=await supabase.from('Resident').select('*').eq('id',linked).maybeSingle();
    if(residentError)throw residentError;
    const text=query.trim().toLowerCase();
    const matches=resident&&(!text||[resident.name,resident.house,resident.national_id,resident.phone,resident.id].some(value=>String(value??'').toLowerCase().includes(text)));
    result={rows:matches?[resident as Resident]:[],count:matches?1:0};
   }
  }
 }else if(statusFilter==='all')result=await getMdpRosterPage({party:'MDP',search:query.trim(),house:'all',gender:'all',age:'all',box:'all'},page,pageSize);else result={rows:[],count:0};if(statusFilter!=='all'&&!serial.trim()){
   const allFirst=await getMdpRosterPage({party:'MDP',search:query.trim(),house:'all',gender:'all',age:'all',box:'all'},1,500);
   const allLast=allFirst.count>500?await getMdpRosterPage({party:'MDP',search:query.trim(),house:'all',gender:'all',age:'all',box:'all'},2,500):{rows:[],count:0};
   const allRows=[...allFirst.rows,...allLast.rows];
   const allIds=allRows.map(r=>Number(r.id));
   if(allIds.length!==allFirst.count)throw new Error('Incomplete roster');
   const [voteResult,callResult,visitResult]=await Promise.all([
    supabase.from('resident_voting_status').select('resident_id').eq('voting_day_id',dayId).in('resident_id',allIds),
    supabase.from('call_center').select('resident_id').eq('vote_status','will-vote').in('resident_id',allIds),
    supabase.from('door_to_door').select('resident_id').eq('vote_status','will-vote').in('resident_id',allIds)
   ]);
   if(voteResult.error||callResult.error||visitResult.error)throw new Error(voteResult.error?.message||callResult.error?.message||visitResult.error?.message);
   const votedIds=new Set((voteResult.data||[]).map(r=>Number(r.resident_id)));
   const plannedIds=new Set([...(callResult.data||[]),...(visitResult.data||[])].map(r=>Number(r.resident_id)));
   const selected=allRows.filter(r=>statusFilter==='voted'?votedIds.has(Number(r.id)):statusFilter==='remaining'?!votedIds.has(Number(r.id)):plannedIds.has(Number(r.id)));
   result={rows:selected.slice((page-1)*pageSize,page*pageSize),count:selected.length};
  }
  const ids=result.rows.map(row=>row.id);const [votesResponse,transportResponse,remarksResponse,serialResponse]=ids.length?await Promise.all([supabase.from('resident_voting_status').select('resident_id,voted_at').eq('voting_day_id',dayId).in('resident_id',ids),supabase.from('transportation').select('resident_id,transport_status').in('resident_id',ids),supabase.from('remarks').select('resident_id,remark,section,recorded_at').in('resident_id',ids).order('recorded_at',{ascending:false}).limit(100),supabase.rpc('mdp_visible_pdf_serials',{p_resident_ids:ids})]):[{data:[],error:null},{data:[],error:null},{data:[],error:null},{data:[],error:null}];if(votesResponse.error)throw votesResponse.error;if(transportResponse.error)throw transportResponse.error;if(remarksResponse.error)throw remarksResponse.error;if(serialResponse.error)throw serialResponse.error;const serials=new Map(((serialResponse.data||[]) as {resident_id:number;pdf_serial:number}[]).map(x=>[String(x.resident_id),x.pdf_serial]));const votes=new Map((votesResponse.data||[]).map((row:any)=>[String(row.resident_id),row]));const transports=new Map((transportResponse.data||[]).map((row:any)=>[String(row.resident_id),row.transport_status]));const latest=new Map<string,any>();for(const row of remarksResponse.data||[])if(!latest.has(String(row.resident_id)))latest.set(String(row.resident_id),row);const mapped=result.rows.map(row=>{const vote=votes.get(String(row.id)),note=latest.get(String(row.id));return {...row,pdf_serial:serials.get(String(row.id)),has_voted:Boolean(vote),voted_at:vote?.voted_at||null,transport_status:transports.get(String(row.id))||null,latest_remark:note?.remark||null,latest_remark_section:note?.section||null,latest_remark_at:note?.recorded_at||null} as MDPVotingResident});if(request!==requestId.current)return;setCount(result.count);setRows(mapped);setPage(current=>clampPage(current,result.count,pageSize))}catch(e){if(request===requestId.current)setError(e instanceof Error?e.message:'Could not load residents')}finally{if(request===requestId.current)setLoading(false)}},[dayId,page,query,serial,statusFilter,summaryRefresh]);
 useEffect(()=>{const timer=window.setTimeout(()=>void load(),220);return()=>window.clearTimeout(timer)},[load]);
 async function createDay(){setError('');setMessage('');if(!name.trim()||!date){setError('Enter a voting day name and date.');return}try{const {data,error}=await supabase.from('voting_days').insert({name:name.trim(),voting_date:date}).select('id,name,voting_date,active').single();if(error)throw error;const newDay=data as VotingDay;setDays(current=>[...current,newDay].sort((a,b)=>a.voting_date.localeCompare(b.voting_date)));setDayId(newDay.id);setName('');setDate('');setPage(1);setMessage('Voting day saved.');notifyMdpReportChanged()}catch(e){setError(e instanceof Error?e.message:'Unable to save voting day')}}
 async function setDayActive(day:VotingDay,active:boolean){const verb=active?'restore':'archive',past=active?'restored':'archived';if(!window.confirm(`${active?'Restore':'Archive'} “${day.name}” (${day.voting_date})? Its turnout history will be kept.`))return;setError('');setMessage('');try{const {data,error}=await supabase.from('voting_days').update({active}).eq('id',day.id).select('id,name,voting_date,active').single();if(error)throw error;setDays(current=>current.map(item=>item.id===day.id?data as VotingDay:item));const activeDays=days.filter(item=>item.active&&item.id!==day.id);if(!active&&dayId===day.id){setDayId(activeDays[0]?.id||'');setRows([]);setCount(0);setPage(1)}if(active&&!dayId){setDayId(day.id);setPage(1)}setMessage(`Voting day ${past}. Its history is preserved.`);notifyMdpReportChanged()}catch(e){setError(e instanceof Error?e.message:e&&typeof e==='object'&&'message'in e&&typeof e.message==='string'?e.message:`Unable to ${verb} voting day`)}}
 async function setVoted(resident:MDPVotingResident,hasVoted:boolean){setSavingId(resident.id);setError('');setMessage('');try{const {error}=await supabase.rpc('mdp_set_resident_vote',{p_resident_id:resident.id,p_voting_day_id:dayId,p_has_voted:hasVoted});if(error)throw error;setRows(current=>current.map(row=>row.id===resident.id?{...row,has_voted:hasVoted,voted_at:hasVoted?new Date().toISOString():null}:row));setMessage(`${resident.name||'Resident'} marked ${hasVoted?'voted':'not yet recorded'}.`);setSummaryRefresh(current=>current+1);notifyMdpReportChanged()}catch(e){const detail=e&&typeof e==='object'&&'message'in e&&typeof e.message==='string'?e.message:e instanceof Error?e.message:'';setError(detail||'Could not update turnout. Check your staff access and try again.')}finally{setSavingId(null)}}
 async function exportFiltered(){
  if(exporting)return;setExporting(true);setError('');
  try{
   const filters={party:'MDP',search:query.trim(),house:'all',gender:'all',age:'all',box:'all'};
   const first=await getMdpRosterPage(filters,1,500);
   const second=first.count>500?await getMdpRosterPage(filters,2,500):{rows:[],count:0};
   const records=[...first.rows,...second.rows];
   if(records.length!==first.count)throw new Error('Incomplete export results');
   const ids=records.map(r=>Number(r.id));
   const [serials,votes,calls,visits]=await Promise.all([
    supabase.rpc('mdp_visible_pdf_serials',{p_resident_ids:ids}),
    supabase.from('resident_voting_status').select('resident_id').eq('voting_day_id',dayId).in('resident_id',ids),
    supabase.from('call_center').select('resident_id').eq('vote_status','will-vote').in('resident_id',ids),
    supabase.from('door_to_door').select('resident_id').eq('vote_status','will-vote').in('resident_id',ids)
   ]);
   const err=serials.error||votes.error||calls.error||visits.error;if(err)throw err;
   const serialMap=new Map(((serials.data||[]) as {resident_id:number;pdf_serial:number}[]).map(r=>[Number(r.resident_id),r.pdf_serial]));
   const votedIds=new Set((votes.data||[]).map(r=>Number(r.resident_id)));
   const plannedIds=new Set([...(calls.data||[]),...(visits.data||[])].map(r=>Number(r.resident_id)));
   let filtered=records.filter(r=>(statusFilter==='all'||(statusFilter==='voted'?votedIds.has(Number(r.id)):statusFilter==='remaining'?!votedIds.has(Number(r.id)):plannedIds.has(Number(r.id))))&&(!serial.trim()||serialMap.get(Number(r.id))===Number(serial)));
   filtered.sort((a,b)=>(serialMap.get(Number(a.id))||9999)-(serialMap.get(Number(b.id))||9999));
   const escape=(value:unknown)=>{let text=String(value??'');if(/^[=+@-]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"'};
   const table=[['MDP Serial','Resident ID','Name','House','National ID','Phone','Voting Plan','Voted'],...filtered.map(r=>[serialMap.get(Number(r.id))||'',r.id,r.name,r.house,r.national_id,r.phone,plannedIds.has(Number(r.id))?'Will vote':'Not recorded',votedIds.has(Number(r.id))?'Voted':'Not yet voted'])];
   const blob=new Blob([String.fromCharCode(0xFEFF)+table.map(row=>row.map(escape).join(',')).join(String.fromCharCode(13,10))],{type:'text/csv;charset=utf-8;'});
   const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download='mdp-voting-'+statusFilter+'-'+new Date().toISOString().slice(0,10)+'.csv';link.click();URL.revokeObjectURL(url);
  }catch(e){setError(e instanceof Error?e.message:'Export failed')}finally{setExporting(false)}
 }
 async function printAggregate(){
  if(printing||loading||!dayId||query.trim()||serial.trim())return;
  setPrinting(true);setError('');
  let frame:HTMLIFrameElement|undefined;
  try{
   const filters={party:'MDP',search:'',house:'all',gender:'all',age:'all',box:'all'};
   const first=await getMdpRosterPage(filters,1,500);
   const second=first.count>500?await getMdpRosterPage(filters,2,500):{rows:[],count:0};
   const records=[...first.rows,...second.rows];
   if(records.length!==first.count)throw new Error('Incomplete report results');
   const ids=records.map(r=>Number(r.id));
   const votes=ids.length?await supabase.from('resident_voting_status').select('resident_id').eq('voting_day_id',dayId).in('resident_id',ids):{data:[],error:null};
   if(votes.error)throw votes.error;
   const voted=new Set((votes.data||[]).map(r=>Number(r.resident_id))).size;
   const total=records.length;
   frame=document.createElement('iframe');
   frame.title='Aggregate turnout report';
   frame.style.cssText='position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
   document.body.appendChild(frame);
   const win=frame.contentWindow;
   if(!win)throw new Error('Unable to open print frame');
   const doc=win.document;
   doc.open();
   doc.write('<!doctype html><html><head><title>Aggregate turnout report</title><style>@page{margin:15mm}body{font:14px system-ui,sans-serif;color:#111}h1{font-size:22px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:12px;text-align:left}</style></head><body><h1>Aggregate turnout report</h1><p id="report-date"></p><table><thead><tr><th>Metric</th><th>Count</th></tr></thead><tbody><tr><td>Total</td><td>'+total+'</td></tr><tr><td>Voted</td><td>'+voted+'</td></tr><tr><td>Not yet voted</td><td>'+(total-voted)+'</td></tr></tbody></table></body></html>');
   doc.close();
   const dateNode=doc.getElementById('report-date');
   if(dateNode)dateNode.textContent=days.find(day=>day.id===dayId)?.voting_date||'';
   win.addEventListener('afterprint',()=>{frame?.remove();setPrinting(false)},{once:true});
   win.focus();win.print();
  }catch(e){frame?.remove();setPrinting(false);setError(e instanceof Error?e.message:'Print report failed')}
 }
 const pages=pageCount(count,pageSize);
 return <div className="space-y-4">
  <section className="panel mdp-vote-hero"><div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]"><div className="mdp-vote-hero-left"><p className="eyebrow">Election day</p><h1 className="mt-1 text-2xl">Voting day</h1>
   {days.some(day=>day.active)&&<label className="mt-5 block max-w-lg"><span className="field-label">Choose voting day</span><select className="field" value={dayId} onChange={e=>{setDayId(e.target.value);setPage(1);setMessage('')}}>{days.filter(day=>day.active).map(day=><option key={day.id} value={day.id}>{day.name} · {new Date(day.voting_date+'T00:00:00').toLocaleDateString()}</option>)}</select></label>}
   {canManage&&<details className="mt-4"><summary className="cursor-pointer text-sm font-bold text-primary">Manage voting days</summary><div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto]"><input className="field" aria-label="Voting day name" value={name} onChange={e=>setName(e.target.value)} placeholder="Name, e.g. Day 1"/><input className="field" aria-label="Voting date" type="date" value={date} onChange={e=>setDate(e.target.value)}/><button className="btn-primary" onClick={createDay}>Add voting day</button></div>{dayId&&<button className="btn-secondary mt-4" onClick={()=>{const day=days.find(item=>item.id===dayId);if(day)void setDayActive(day,false)}}>Archive selected day</button>}<div className="mt-4 border-t border-border pt-4"><p className="text-sm font-semibold text-navy">Archived days</p><div className="mt-2 space-y-2">{days.filter(day=>!day.active).map(day=><div key={day.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-3 text-sm"><span>{day.name} · {new Date(day.voting_date+'T00:00:00').toLocaleDateString()}</span><button className="btn-secondary" onClick={()=>void setDayActive(day,true)}>Restore</button></div>)}{!days.some(day=>!day.active)&&<p className="text-xs text-body">No archived voting days.</p>}</div></div></details>}
  <div className="mdp-vote-shortcuts"><button type="button" onClick={()=>{setStatusFilter('all');setSerial('');setQuery('');setPage(1)}}><strong>540</strong><span>PDF residents</span></button><button type="button" onClick={()=>{setStatusFilter('remaining');setSerial('');setQuery('');setPage(1)}}><strong>Find</strong><span>Remaining voters →</span></button><Link href="/mdp/residents/"><strong>Search</strong><span>Resident directory →</span></Link></div>
  </div><MDPTurnoutOverview dayId={dayId} refresh={summaryRefresh} selected={statusFilter} onSelect={filter=>{setStatusFilter(filter);setSerial('');setQuery('');setPage(1)}}/></div>
  </section>
  {error&&<div role="alert" className="error-banner">{error}</div>}{message&&<div role="status" className="info-banner">{message}</div>}
  <section className="panel space-y-3"><div className="flex flex-wrap gap-2" role="group" aria-label="Voting status filter">{([["all","All"],["will-vote","Target"],["voted","Voted"],["remaining","Not yet voted"]] as const).map(([key,label])=><button key={key} type="button" onClick={()=>{setStatusFilter(key);setPage(1)}} className={statusFilter===key?"btn-primary":"btn-secondary"}>{label}</button>)}</div><div className="grid gap-3 sm:grid-cols-[minmax(160px,240px)_1fr]"><label className="block"><span className="field-label">MDP serial number (1–540)</span><input className="field" inputMode="numeric" type="text" aria-label="MDP serial number" value={serial} onChange={e=>{setSerial(e.target.value.replace(/[^0-9]/g,''));setPage(1)}} placeholder="e.g. 283"/></label><label className="block"><span className="field-label">Search resident</span><input className="field" type="search" value={searchDraft} onChange={e=>setSearchDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){setQuery(searchDraft);setPage(1)}}} placeholder="Name, national ID, record ID, house, phone"/></label><button type="button" className="btn-primary self-end" onClick={()=>{setQuery(searchDraft);setPage(1)}}>Search →</button></div><div className="flex flex-wrap items-center justify-between gap-3"><div className="flex gap-2"><button type="button" className={viewMode==='grid'?'btn-primary':'btn-secondary'} onClick={()=>setViewMode('grid')}>Grid</button><button type="button" className={viewMode==='house'?'btn-primary':'btn-secondary'} onClick={()=>setViewMode('house')}>House Group</button><button type="button" className="btn-secondary" disabled={exporting||loading} onClick={()=>void exportFiltered()}>{exporting?'Exporting…':'Export filtered CSV ↓'}</button><button type="button" className="btn-secondary" disabled={printing||loading||!dayId||!!query.trim()||!!serial.trim()} title="Overall turnout totals only; clear individual search filters before printing" onClick={()=>void printAggregate()}>{printing?'Preparing PDF…':'Print / Save as PDF'}</button></div><div className="flex items-center gap-3 text-sm text-body"><span>{loading?'Loading residents…':`${count.toLocaleString()} matching residents`}</span><span>{page} / {pages}</span></div></div>
   <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{(viewMode==='house'?[...rows].sort((a,b)=>String(a.house||'').localeCompare(String(b.house||''))):rows).map((resident,index,all)=><Fragment key={resident.id}>{viewMode==='house'&&(index===0||String(all[index-1].house||'')!==String(resident.house||''))&&<div className="col-span-full rounded-lg bg-slate-100 px-3 py-2 font-bold text-navy">{resident.house||'Unknown house'} · {all.filter(r=>r.house===resident.house).length}</div>}<ResidentCard resident={resident as Resident} showParty={false}>
    <div className="mb-2 text-sm font-semibold text-primary">{resident.pdf_serial?'MDP #'+resident.pdf_serial:'Serial not linked'}</div><TaskState label="Voting day" status={votingStatusLabel(resident.has_voted)} icon="vote" complete={resident.has_voted}/>
    <div className="mt-3"><ResidentFields resident={resident as Resident} includeBox={false}/></div>
    <div className="mt-3 grid gap-2 sm:grid-cols-2"><Link href={`/mdp/resident-profile/?id=${resident.id}`} className="btn-secondary text-center">Resident details</Link>{canRecord&&<button className={resident.has_voted?'btn-secondary':'btn-primary'} disabled={savingId===resident.id||loading} onClick={()=>void setVoted(resident,!resident.has_voted)}>{savingId===resident.id?'Saving…':resident.has_voted?'Undo vote':'Mark voted'}</button>}</div>
    {(resident.transport_status||resident.latest_remark)&&<details className="mt-3 rounded-xl border border-border bg-slate-50 px-3 py-2"><summary className="cursor-pointer py-1 text-sm font-semibold text-navy">Other resident updates</summary><div className="mt-2 space-y-2 text-xs text-body">{resident.transport_status&&<p><strong>Transport:</strong> {resident.transport_status.replaceAll('-',' ')}</p>}{resident.latest_remark&&<p className="whitespace-pre-wrap"><strong>Latest remark:</strong> {resident.latest_remark}</p>}</div></details>}
   </ResidentCard></Fragment>)}{!loading&&rows.length===0&&<div className="empty-state sm:col-span-2 xl:col-span-3">{dayId?'No matching residents found.':'No active voting day. Add a day or restore one from the archived list.'}</div>}</div>
   <div className="flex justify-end gap-2"><button className="btn-secondary" disabled={loading||page<=1} onClick={()=>setPage(value=>value-1)}>Previous</button><button className="btn-secondary" disabled={loading||page>=pages} onClick={()=>setPage(value=>value+1)}>Next</button></div>
  </section>
 </div>
}
