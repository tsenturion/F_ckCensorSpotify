(() => {
'use strict';
if (window.__spotifyReplacements) return;
window.__spotifyReplacements=true;
const endpoint='http://127.0.0.1:49838/__LOCAL_KEY__/';
const style=document.createElement('style'); style.textContent=__CSS__; document.head.append(style);
const $=(s,node=document)=>node.querySelector(s), $$=(s,node=document)=>Array.from(node.querySelectorAll(s));
const text=x=>String(x??'').replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));
const normKey=s=>String(s||'').normalize('NFKC').toLocaleLowerCase('ru-RU').replace(/ё/g,'е').replace(/\s+/g,' ').trim();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function openExternal(url){
 if(!/^https:\/\//i.test(String(url||'')))return false;
 let opened=false;
 try{
  const a=document.createElement('a');a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.style.display='none';
  document.body.append(a);a.click();a.remove();opened=true
 }catch{}
 if(!opened){try{window.open(url,'_blank','noopener,noreferrer');opened=true}catch{}}
 return opened
}
const stamp=ms=>Number.isFinite(ms)?Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0'):'—';
const date=n=>new Date(n*1000).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const icons={flag:'M5 21V4c4-4 10 4 15 0v11c-5 4-11-4-15 0',close:'M5 5l14 14M19 5 5 19',left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',tick:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3 3 7-7',check:'M4 12l5 5L20 6',bars:'M4 9v6m4-10v14m4-16v18m4-14v10m4-8v6',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',search:'M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0',refresh:'M3 10a9 9 0 1 1 2 8M3 4v6h6',song:'M9 18V5l12-2v13M9 18a3.5 2.8 0 1 1-7 0 3.5 2.8 0 1 1 7 0M21 16a3.5 2.8 0 1 1-7 0 3.5 2.8 0 1 1 7 0',play:'M6 4l14 8-14 8Z',pause:'M6 5h4v14H6zM14 5h4v14h-4z',link:'M14 3h7v7m0-7L10 14M10 5H4v15h15v-6',copy:'M9 9h12v12H9zM5 15H3V3h12v2',download:'M12 3v12m-5-5 5 5 5-5M5 21h14'};
function icon(k,n=18,solid=false){return '<svg aria-hidden="true" width="'+n+'" height="'+n+'" viewBox="0 0 24 24" fill="'+(solid?'currentColor':'none')+'" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>'}
const btn=(a,html,cl='',title='')=>'<button type="button" class="'+cl+'" data-rpl="'+a+'" '+(title?'aria-label="'+text(title)+'" title="'+text(title)+'"':'')+'>'+html+'</button>';
const small=(a,k,title,extra='')=>btn(a,icon(k,17),'small '+extra,title);
function element(id,cl=''){const el=document.createElement('div');el.className='rpl '+cl;el.id=id;return el}
const side=element('rpl-side'),card=element('rpl-warning'),room=element('rpl-room');
let S,flag,libPending,libBusy=false,busy=false,offline=true,known=new Map(),knownByKey=new Map(),knownByTitle=new Map(),catalog=new Map(),state={rows:[],version:-1};
// Spicetify может заменить объект Player во время инициализации, поэтому не держим старую ссылку.
const P=new Proxy({},{get(_,k){
 const player=window.Spicetify?.Player,v=player?.[k];
 return typeof v==='function'?v.bind(player):v
}});
function nativeState(){
 try{return S?.Platform?.PlayerAPI?.getState?.()||null}catch{return null}
}
function nativePosMs(state=nativeState()){
 return state?Number(state.positionAsOfTimestamp||0)+(state.isPaused?0:Math.max(0,Date.now()-Number(state.timestamp||0))):0
}
function nativePaused(){return nativeState()?.isPaused!==false}
function nativePause(){try{S?.Platform?.PlayerAPI?.pause?.()}catch{}}
function nativeResume(){try{S?.Platform?.PlayerAPI?.resume?.()}catch{}}
function nativeSeek(ms){try{S?.Platform?.PlayerAPI?.seekTo?.(ms)}catch{}}
async function nativePlayUri(uri){return S?.Platform?.PlayerAPI?.play?.({uri},{},{})}
function ensurePlayerOrigin(){
 const raw=window.Spicetify,api=raw?.Platform?.PlayerAPI,player=raw?.Player;
 if(!api||!player||player.origin===api)return;
 try{Object.defineProperty(player,'origin',{configurable:true,get(){return window.Spicetify?.Platform?.PlayerAPI}})}catch{}
}
let tab='all',filter='',selected='',variant=0,detail=false,lookupId='',notice=null,current=null,hidden='';
let job=null,serial=0,audio=null,lastClientError='',requestedRefresh=null,lookupVersion=-1,openFiles=null;
let panelMenu='',panelCue={uri:'',position:0};
const saving=new Set();
const approving=new Set();
let menu=null;
const sourceNames={s3:'Каталог S3',catalog:'Каталог GitHub',repos:'Репозитории GitHub',matches:'Привязки Spotify',history:'Даты записей GitHub'};
const catalogName=source=>source==='s3'?'S3':'GitHub';
function catalogVersion(record){
 const versioned=record.catalog==='s3'?record.catalogVersioned:!record.unversioned;
 return versioned?'версия '+(record.catalogVersion||record.v):'без номера версии'
}
const statuses={all:'Все',compare:'Сравнить',pending:'В поиске',warn:'В базе',unverified:'Проверить',approved:'Подходит',done:'Готово',blocked:'Исключены'};
const statIcons={compare:'bars',pending:'clock',warn:'flag',unverified:'clock',approved:'tick',done:'tick',blocked:'close'};
const valid=u=>/^spotify:track:[A-Za-z0-9]{22}$/.test(u||'');
const toast=element('rpl-toast');
toast.setAttribute?.('role','status');
let toastTimer;
function notify(msg,error=false){
 const duration=error?6000:3600;
 if(!room.isConnected)return S?.showNotification?.(msg,error,duration);
 clearTimeout(toastTimer);
 toast.textContent=msg;
 toast.classList.toggle('error',error);
 document.body.append(toast);
 toastTimer=setTimeout(()=>toast.remove(),duration)
}
const warn=msg=>notify(msg,true);
const info=msg=>notify(msg);
async function request(path,data={},binary=false,timeout=15000){
 const r=await fetch(endpoint+path,{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',redirect:'error',body:JSON.stringify(data),signal:AbortSignal.timeout(binary?120000:timeout)});
 if(!r.ok){
  const reason=await r.json().catch(()=>({}));
  throw Error(reason?.error||('HTTP '+r.status))
 }
 return binary?r.arrayBuffer():r.json()
}
const diag=msg=>request('diagnostic',{text:msg}).catch(()=>{});
function sync(data){
 if(!data||data.same||data.version<state.version)return;
 const prior=selectedVariant();
 state=data;known=new Map(state.rows.map(t=>[t.uri,t]));offline=false;
 if(prior){
  const n=selectedRow()?.variants?.findIndex(x=>x.key===prior.key)??-1;
  variant=Math.max(0,n)
 }
 if(job?.kind==='clip'&&!known.get(job.uid)?.variants.some(x=>x.key===job.key))stopPreview(false);
 if(requestedRefresh!=null&&state.completed>requestedRefresh){
  requestedRefresh=null;
  const trouble=Object.entries(state.sources||{}).filter(([,v])=>v.error).map(([k,v])=>sourceNames[k]+' · '+v.error);
  if(state.failed)warn('Проверка неполная. '+(state.refreshError||trouble.join(', ')));
  else info('Проверка завершена · '+catalogName(state.catalogSource)+' · '+state.count+' записей')
 }
 knownByKey=new Map();knownByTitle=new Map();
 for(const [uri,t] of known){
  const title=normKey(t.title),artist=normKey(t.artist);
  knownByKey.set(title+'\u0001'+artist,uri);
  const list=knownByTitle.get(title);if(list)list.push(uri);else knownByTitle.set(title,[uri]);
 }
 if(S){update(true);if(room.isConnected)showRoom(true)}
}
async function status(){
 if(busy)return;
 busy=true;
 try{
  const result=await request('status',{version:offline?-1:state.version});
  if(!result.same)sync(result)
  offline=false
 }catch{
  if(requestedRefresh!=null){requestedRefresh=null;warn('Нет связи со службой. Результат проверки неизвестен.')}
  if(!offline){offline=true;if(room.isConnected)showRoom(true)}
 }
 finally{busy=false}
}
async function transmit(){
 if(!libPending||libBusy)return;
 libBusy=true;
 const tracks=libPending;
 try{sync(await request('library',{tracks}));if(libPending===tracks)libPending=null}
 catch{setTimeout(transmit,8000)}
 finally{libBusy=false}
}
window.addEventListener('replacements-library',ev=>{
 if(!Array.isArray(ev.detail)||!ev.detail.length)return;
 libPending=ev.detail;catalog=new Map(ev.detail.map(t=>[t.uri,t]));transmit()
});
function art(t){
 let id=(t.img||'').replace(/^spotify:image:/,'');
 if(/^[a-f0-9]{40}$/i.test(id))id='https://i.scdn.co/image/'+id;
 if(!/^https:\/\/(?:i\.scdn\.co|image-cdn(?:-[a-z]+)?\.spotifycdn\.com)\//.test(id))return '<span class="tile">'+icon('song',21)+'</span>';
 return '<img class="tile" alt="" loading="lazy" src="'+text(id)+'">'
}
const playerProbe={calls:0,updates:0,uri:'',error:''};
function fromPlayer(){
 playerProbe.calls++;
 try{
 ensurePlayerOrigin();
 const state=nativeState(),x=state?.item||P?.data?.item,u=x?.uri;
 playerProbe.uri=u||'';
 if(!valid(u))return null;
 const m=x.metadata||{},existing=catalog.get(u);
 if(existing)return {...existing,playable:true,img:existing.img||m.image_url||''};
 const artists=Array.isArray(x.artists)?x.artists.map(a=>a.name).filter(Boolean):[];
 if(!artists.length)for(const k of Object.keys(m).filter(k=>/^artist_name(?::\d+)?$/.test(k)).sort())if(m[k])artists.push(m[k]);
 return {uri:u,title:x.name||m.title||'',artist:artists.join(', '),album:x.album?.name||m.album_title||'',img:m.image_url||m.image_large_url||'',ms:Number(state?.duration||P.getDuration?.()||m.duration||0),playable:true}
 }catch(e){playerProbe.error=e.name+': '+e.message;return null}
}
async function locate(uri){
 if(uri===current?.uri)return current;
 if(catalog.has(uri))return catalog.get(uri);
 if(known.has(uri))return known.get(uri);
 const data=await S.CosmosAsync.get('https://api.spotify.com/v1/tracks/'+uri.split(':')[2]);
 if(!data?.name||!data.artists)throw Error('metadata');
 return {uri,title:data.name,artist:data.artists.map(x=>x.name).join(', '),album:data.album?.name||'',ms:data.duration_ms,img:data.album?.images?.[0]?.url||'',playable:data.is_playable!==false}
}
async function mutate(op,t,body={}){
 if(!t?.uri)return;
 try{
  const data=await request(op,{uri:t.uri,track:{uri:t.uri,title:t.title,artist:t.artist,ms:t.ms,album:t.album,img:t.img,playable:t.playable},...body});
  if(op==='clear'||op==='dismiss'||op==='block'){
   if(current?.uri===t.uri){hidden=t.uri;notice=null}
  }
  if(op==='allow'||op==='bind'){hidden='';notice=null;lookupVersion=-1}
  if(op==='mark'){hidden='';selected=t.uri;variant=0;tab='all';filter='';openFiles=null;detail=true}
  if(['select','bind','allow','block','reset','clear','reject'].includes(op)&&selected===t.uri){
   if(op!=='bind')tab='all';
   variant=0
  }
 sync(data);return true
 }catch(e){warn('Действие не сохранено. '+(e.message||'Нет подключения к SpotifyModRepair'));diag('Ошибка действия '+op+' '+e.name);return false}
}
async function approveReference(t,v){
 if(!t||!v||approving.has(t.uri))return false;
 approving.add(t.uri);
 if(room.isConnected){renderPanel();position()}
 info('Скачиваю полный файл…');
 try{
  const data=await request('approve',{uri:t.uri,id:v.id,track:{uri:t.uri,title:t.title,artist:t.artist,ms:t.ms,
   album:t.album,img:t.img,playable:t.playable}},false,300000);
  tab='all';variant=0;openFiles=null;selected=t.uri;detail=true;
  sync(data);
  variant=0;
  if(room.isConnected){showRoom(true);renderPanel()}
  info('Полный файл скачан · Подходит');
  return true
 }catch(e){
  warn('Полный файл не скачан. '+(e.message||'Нет подключения к SpotifyModRepair'));
  diag('Ошибка загрузки полного файла '+e.name);
  return false
 }finally{
  approving.delete(t.uri);
  if(room.isConnected){renderPanel();position()}
 }
}
async function mark(uri,wrong=false,changeReason=false){
 if(!valid(uri)||saving.has(uri))return false;
 const snapshot=nativeState(),playing=snapshot?.item?.uri===uri;
 const pos=playing?Math.max(0,Math.round(nativePosMs(snapshot))):null;
 saving.add(uri);
 try{
  const t=playing?fromPlayer():await locate(uri);
  if(t?.uri!==uri||!t.artist||!t.title)throw Error('metadata');
  if(await mutate('mark',t,{ms:pos,wrong,changeReason})){
   const saved=known.get(uri);
   if(!saved?.marked){warn('Трек исключён из списка замен.');return false}
   info('В заменах · '+t.title+(saved.mark!=null?' · '+stamp(saved.mark):''));
   if(!parentSlot()&&!room.isConnected){hidden='';showCard(true)}
   return true
  }
 }catch{warn('Не удалось прочитать данные трека. Открой его в Spotify и повтори отметку.')}
 finally{saving.delete(uri)}
 return false
}
async function flagTrack(uri,wrong=false){
 if(!valid(uri))return;
 const row=known.get(uri);
 if(row?.blocked||row?.marked&&!wrong){openRoom(uri);return}
 if(await mark(uri,wrong,wrong)&&wrong)openRoom(uri)
}
function registerMenu(){
 const api=S?.ContextMenu;
 if(menu||!api?.Item||!api?.SubMenu)return;
 const single=uris=>uris?.length===1&&valid(uris[0]);
 const actions=[
  new api.Item('Отметить цензуру',([u])=>flagTrack(u),([u])=>!known.get(u)?.marked&&!known.get(u)?.blocked),
  new api.Item('Другая запись',([u])=>flagTrack(u,true),([u])=>!known.get(u)?.blocked),
  new api.Item('Сравнить версии',([u])=>openRoom(u),([u])=>known.has(u)),
  new api.Item('Привязать свой файл',([u])=>chooseFile(u),([u])=>!known.get(u)?.blocked),
  new api.Item('Только Spotify',([u])=>setBlocked(u,true),([u])=>!known.get(u)?.blocked),
  new api.Item('Разрешить замены',([u])=>setBlocked(u,false),([u])=>!!known.get(u)?.blocked),
  new api.Item('Снять отметку и выбор',([u])=>mutate('clear',known.get(u)),([u])=>!!known.get(u)?.marked)
 ];
 menu=new api.SubMenu('Замены',actions,single);
 try{menu.register()}catch(e){menu=null;diag('Меню трека '+e.name)}
}
async function setBlocked(uri,on){
 try{
  const t=await locate(uri);
  if(await mutate(on?'block':'allow',t))info(on?'Для трека оставлен только Spotify':'Замены снова разрешены')
 }catch{warn('Не удалось получить название трека.')}
}
function orderedFiles(track,files){
 const normalizeTitle=s=>mixKey(String(s||'').replace(/\s*[\[(](?:feat\.?|ft\.?|prod\.?)\s[^)\]]+[\])]/gi,''));
 const artists=s=>String(s||'').split(/,|;| & | feat\.? | ft\.? | × /i).map(mixKey).filter(Boolean);
 const title=normalizeTitle(track.title),names=artists(track.artist);
 const score=f=>{
  const file=normalizeTitle(f.name.split('/').pop().replace(/\.[^.]+$/,''));
  const who=artists(f.artist);
  const contains=s=>s&&(' '+file+' ').includes(' '+s+' ');
  const match=names.some(a=>who.includes(a)||contains(a));
  const name=title&&normalizeTitle(f.title)===title?4:contains(title)?2:0;
  return name+(match?1:0)
 };
 return files.map(f=>({f,score:score(f)})).sort((a,b)=>b.score-a.score||
  (b.f.recent||0)-(a.f.recent||0)||mixCollator.compare(a.f.name,b.f.name)).map(item=>item.f)
}
async function chooseFile(uri){
 if(!valid(uri))return;
 try{
  const inside=room.isConnected&&!mix.active&&selected===uri;
  const [track,data]=await Promise.all([locate(uri),request('files')]);
  if(inside){
   if(!room.isConnected||mix.active||selected!==uri)return;
   detail=true;position()
  }else openRoom(uri);
  openFiles={track,files:orderedFiles(track,data.files),query:''};
  renderPanel();$('aside',room).scrollTop=0;$('aside input',room)?.focus()
 }catch{warn('Не удалось получить список файлов из папки music.')}
}
function filePanel(el){
 const {track,files,query}=openFiles;
 el.innerHTML='<div class="row panelHead">'+small('cancelFile','left','Назад')+'<h2>Свой файл</h2>'+small('exit','close','Закрыть','push')+'</div>'+
  '<b>'+text(track.artist)+' — '+text(track.title)+'</b><div class="message">Выбери запись из Desktop\\music. Она получит приоритет для этого трека.</div>'+
  '<input type="search" aria-label="Поиск по файлам" placeholder="Название или папка" value="'+text(query)+'"><div class="fileList"></div>';
 const input=$('input',el);
 function draw(){
  if(!openFiles)return;
  const q=normKey(input.value);
  openFiles.query=input.value;
  $('.fileList',el).innerHTML=files.filter(f=>normKey(f.artist+' '+f.title+' '+f.name).includes(q)).map(f=>
    btn('bind:'+f.id,'<span class="grow"><b class="cut">'+text(f.artist)+' — '+text(f.title)+'</b><span class="cut muted">'+text(f.name)+'</span></span><span>'+stamp(f.ms)+'</span>','row file',f.name)
  ).join('')||'<span class="message">Подходящих файлов нет. Папка music проверяется каждые 25 секунд.</span>'
 }
 input.oninput=draw;draw()
}
function slot(){return $('.main-yourLibraryX-libraryContainer')||$('.main-yourLibraryX-header')?.parentElement||$('.Root__nav-bar nav')||$('.Root__nav-bar')}
function mountSide(){
 const node=slot();if(!node)return;
 if(side.parentNode!==node){
  const first=Array.from(node.children).find(c=>c.matches('.main-yourLibraryX-header,.main-yourLibraryX-rootListHeader')||c.querySelector('.main-yourLibraryX-header'));
  if(first)first.after(side);else node.prepend(side)
 }
 side.classList.toggle('compact',node.getBoundingClientRect().width<167);
 side.classList.toggle('active',room.isConnected);
 const n=state.rows.filter(t=>t.status==='compare').length;
 const key=n+'-'+offline+'-'+state.rows.length;
 if(side.dataset.key===key)return;
 side.dataset.key=key;
 side.innerHTML=btn('open','<span class="tile">'+icon('flag',22)+'</span><span class="grow"><b class="cut">Замены</b><span class="cut muted">'+(offline?'Нет подключения':n?'На проверке · '+n:'Записей · '+state.rows.length)+'</span></span>'+(n?'<span class="badge">'+n+'</span>':''),'','Открыть замены')
}
function parentSlot(){
 const panel=$('.main-nowPlayingView-container')||$('.main-nowPlayingView-mainContainer')||$('#Desktop_PanelContainer_Id [data-testid="now-playing-view"]')||$('[data-testid="now-playing-view"]');
 if(!panel||panel.clientWidth<180)return null;
 // В Spotify 1.3.14 карточка вставляется под блоком названия и исполнителя.
 const info=panel.querySelector('.main-nowPlayingView-contextItemInfo');
 if(info?.parentElement){
  const next=info.nextElementSibling;
  return next?{node:info.parentElement,before:next}:{node:info.parentElement,after:info};
 }
 const cover=panel.querySelector('.main-nowPlayingView-nowPlayingWidget');
 if(cover?.parentElement){
  const next=cover.nextElementSibling;
  return next?{node:cover.parentElement,before:next}:{node:cover.parentElement,after:cover};
 }
 const song=panel.querySelector('[data-testid="context-item-info-title"],[data-testid="nowplaying-track-link"],a[href^="/track/"]');
 if(song){
  let x=song;
  while(x&&x!==panel&&x.parentElement!==panel){
   const b=x.getBoundingClientRect();
   if(b.width>=panel.clientWidth*.74&&b.height>=48&&b.height<panel.clientHeight*.85&&x.parentElement?.children.length>1){
    const wrapper=x.parentElement;
    if(getComputedStyle(wrapper).flexDirection!=='row'||getComputedStyle(wrapper).display!=='flex')return {node:wrapper,after:x}
   }
   x=x.parentElement
  }
 }
 const below=panel.querySelector('[data-testid*="lyrics"],[data-testid*="artist-card"],[data-testid*="next-track"]');
 if(below){let x=below;while(x.parentElement!==panel&&x.parentElement?.children.length===1)x=x.parentElement;return {node:x.parentElement,before:x}}
 return {node:panel,after:panel.firstElementChild}
}
function showCard(force=false){
 const row=known.get(current?.uri),rec=row?.record||notice;
 if(!current||row?.blocked||room.isConnected||hidden===current.uri||(!row?.marked&&!rec)){card.remove();return}
 const host=parentSlot();
 if(!host&&!force&&!card.classList.contains('float')){card.remove();return}
 card.classList.toggle('float',!host);
 if(host){
  if(card.parentElement!==host.node){
   if(host.before)host.before.before(card);else if(host.after)host.after.after(card);else host.node.prepend(card)
  }
 }else if(!card.isConnected)document.body.append(card);
 const marked=row?.marked,done=row?.status==='done',approved=row?.status==='approved',ready=row?.variants?.length;
 const key=[current.uri,marked,done,approved,ready,rec?.catalog,rec?.catalogVersion,rec?.v,rec?.modified,rec?.review,row?.status,row?.mark,row?.stale,state.active].join('|');
 if(card.dataset.key!==key){
  card.dataset.key=key;card.classList.toggle('is-marked',!!marked);
  const title=approved?'Подходит':done?'Выбрано':row?.status==='unverified'?'Проверь звук':row?.stale?'Есть изменения':marked?'Отмечено':'Возможна цензура';
  const reason=approved?'Полный файл скачан и выбран':marked?(done?'Сохранено в «Заменах»':ready?'Найдено вариантов · '+ready:'Поиск других версий'):rec?.review?'Длительность отличается':'Есть в базе F_ckCensor';
  card.innerHTML='<div class="row"><span class="tint">'+icon(marked?'tick':'flag',16,!marked)+'</span><span class="title cut">'+title+'</span>'+(marked?btn('unmark','Отменить','bare push'):small('dismiss','close','Скрыть до обновления версии','push'))+'</div>'+
    '<div class="source cut" title="'+text(rec?'F_ckCensor · '+catalogName(rec.catalog)+' · '+catalogVersion(rec):'')+'">'+reason+'</div>'+
    '<div class="row"><time class="tint"></time><span class="miniTrack grow"><i></i></span>'+btn(marked?'goto':'mark',icon(marked?'bars':'search',15)+(marked?(ready&&!done?'Сравнить версии':'К заменам'):'Найти оригинал'),'pill')+'</div>';
 }
 const at=row?.mark??Math.max(0,nativePosMs());
 $('time',card).textContent=stamp(at);$('.miniTrack i',card).style.width=Math.min(100,at*100/(current.ms||1))+'%'
}
function decorate(){
 for(const row of $$(ROW_SELECTOR)){
  const title=row.querySelector('.main-trackList-rowMainContentTitle');if(!title)continue;
  const uri=rowUri(row,title),t=uri?known.get(uri):null;
  const kind=t&&!t.blocked?((t.status==='done'||t.status==='approved')?'done':(t.record||t.marked)?'risk':'none'):'none';
  title.classList.toggle('rpl-done',kind==='done');
  title.classList.toggle('rpl-risk',kind==='risk');
  const ready=!!t&&!t.blocked&&(!!t.chosen||(!t.playable&&!!t.auto));
  row.classList.toggle('rpl-row-playable',ready);
  if(ready){
   const play=row.querySelector('.main-trackList-rowImagePlayButton,[data-testid="play-button"]');
   if(play?.disabled){play.dataset.rplDisabled='1';play.disabled=false;play.removeAttribute('aria-disabled')}
  }else{
   const play=row.querySelector('[data-rpl-disabled]');
   if(play){delete play.dataset.rplDisabled;if(t?.playable===false)play.disabled=true}
  }
  const marker=row.querySelector('.main-trackList-rowMarker');
  const currentVirtual=virtual.active&&uri===virtual.uri;
  let oldNative=false,oldNumber='';
  if(virtual.active&&!currentVirtual&&virtual.nativeUri&&uri===virtual.nativeUri&&
     marker?.querySelector('img[src*="equaliser"]')){
   oldNumber=rowNumberFor(row);oldNative=!!oldNumber;
  }
  row.classList.toggle('rpl-row-current',!!currentVirtual);
  row.classList.toggle('rpl-row-prev-native',oldNative);
  if(marker){
   if(oldNative)marker.dataset.rplNumber=oldNumber;
   else delete marker.dataset.rplNumber;
  }
 }
}
function rowNumberFor(row){
 const rows=$$('.Root__main-view .main-trackList-trackListRow'),index=rows.indexOf(row);
 if(index<0)return '';
 const number=r=>{
  const text=r?.querySelector('.main-trackList-number')?.textContent?.replace(/[^\d]/g,'');
  return text?Number(text):NaN
 };
 for(let i=index-1;i>=0;i--){const n=number(rows[i]);if(Number.isFinite(n))return String(n+index-i)}
 for(let i=index+1;i<rows.length;i++){const n=number(rows[i]);if(Number.isFinite(n))return String(n-(i-index))}
 return '';
}
function update(force=false){
 if(!S)return;
 playerProbe.updates++;
 current=fromPlayer();
 const u=current?.uri||'';
 if(job?.kind==='original'&&job.started&&nativeState()?.item?.uri!==job.uid)stopPreview(false);
 if(job?.kind==='clip'&&nativeState()?.item?.uri!==job.originalUri)stopPreview(false);
 if(lookupId!==u){
  hidden='';notice=null;lookupId=u;lookupVersion=-1;card.classList.remove('float');
 }
 if(known.has(u)||catalog.has(u)){notice=null}
 else if(current?.title&&!offline&&lookupVersion!==state.version){
  const version=lookupVersion=state.version;
  request('lookup',{track:current}).then(d=>{
   if(lookupId===u&&lookupVersion===version){notice=d.record;update(true)}
  }).catch(()=>{if(lookupVersion===version)lookupVersion=-1})
 }
 const row=known.get(u),risk=!!(row?.record||notice);
 if(flag){
  flag.element.classList.toggle('warn',risk&&!row?.marked);
  flag.element.classList.toggle('saved',!!row?.marked&&!row?.blocked);
  const l=row?.blocked?'Только Spotify · открыть настройки трека':row?.marked?'Открыть замену':risk?'Возможна цензура · отметить момент':'Отметить трек для замены';
  if(flag.label!==l){flag.label=l;flag.icon=icon('flag',18,!row?.blocked&&(risk||row?.marked));flag.element.innerHTML=flag.icon;flag.element.title=l;flag.element.setAttribute('aria-label',l)}
  flag.element.style.display=u?'grid':'none'
 }
 mountSide();showCard();if(force)decorate();
}


function position(){
 if(!room.isConnected)return;
 const left=$('.Root__nav-bar')||side.closest('nav')||slot();
 const nav=$('.Root__top-bar')||$('header[data-testid="topbar"]')||$('.main-globalNav-globalNav');
 const main=$('.Root__main-view')||$('[data-testid="main-view"]')||$('main');
 const bottom=$('.Root__now-playing-bar')||$('[data-testid="now-playing-bar"]');
 const a=left?.getBoundingClientRect(),b=main?.getBoundingClientRect(),c=bottom?.getBoundingClientRect(),d=nav?.getBoundingClientRect();
 const x=Math.max(8,Math.min(innerWidth*.48,a?.right? a.right+8:b?.left||8));
 const y=Math.max(6,Math.min(105,b?.top>0?b.top:(d?.bottom||60)+5));
 Object.assign(room.style,{left:x+'px',right:'8px',top:y+'px',bottom:Math.max(76,c?.height?innerHeight-c.top+7:91)+'px'});
 room.classList.toggle('tight',room.clientWidth<1020);
 room.classList.toggle('narrow',room.clientWidth<740);
 room.classList.toggle('detail',detail);room.classList.toggle('list',!detail)
}
function openRoom(uri){
 mix.active=false;
 if(job)stopPreview(true);
 openFiles=null;
 if(uri){selected=uri;filter='';tab='all';variant=preferredPanelVariant(known.get(uri))}
 panelMenu='';
 detail=!!uri;
 document.body.append(room);side.classList.add('active');card.remove();
 showRoom(false);status()
}
function closeRoom(){
 mix.active=false;closeMixMenu();panelMenu='';
 if(job)stopPreview(true);
 toast.remove();openFiles=null;room.remove();side.classList.remove('active');showCard()
}
function rowsFor(){
 const words=filter.trim().toLocaleLowerCase().split(/\s+/);
 return state.rows.filter(t=>(tab==='all'||(tab==='warn'?t.record:t.status===tab))&&words.every(w=>(t.title+' '+t.artist+' '+t.album).toLocaleLowerCase().includes(w)))
}
// Полное прослушивание не выбирает версию и не переводит её в «Готово».
const listenable=v=>v?.kind==='local'||(v?.kind==='fcensor'&&v.stored===true);
function listenVariant(t){
 if(!t||t.blocked)return null;
 const preferred=variantById(t,t.chosen)||variantById(t,t.auto);
 if(listenable(preferred))return preferred;
 if(t.chosen||t.stale)return null;
 return t.variants.find(listenable)||null
}
function listenItem(t,v){
 return {id:t.uri,title:t.title,artist:t.artist,img:t.img,ms:v.ms||t.ms,
  replacement:{uri:t.uri,id:v.id,key:v.key,version:v.version},tab,filter}
}
function queueItemAvailable(t){
 const req=t.replacement;
 if(!req)return mix.available.has(t.id);
 const row=known.get(req.uri),v=variantById(row,req.id);
 return !row?.blocked&&listenable(v)&&v.key===req.key&&v.version===req.version
}
function sameListenView(t){
 return !!t?.replacement&&t.tab===tab&&t.filter===filter
}
function listenPanelVariant(t){
 const v=t?.variants?.[variant];
 return v?.kind==='reference'&&t.approved===v.id?chosenVariant(t):v
}
function preferredPanelVariant(t){
 if(!t?.variants?.length)return -1;
 const index=t.variants.findIndex(v=>v.id===(t.chosen||t.auto));
 return Math.max(0,index)
}
async function playReplacements(uri='',specific=null){
 const s=mix.session,track=s?.track;
 const candidate=uri?known.get(uri):null;
 const pick=specific||listenVariant(candidate);
 if(track?.replacement&&!s.ended&&(uri?track.id===uri&&track.replacement.id===pick?.id:sameListenView(track))){
  return toggleMix()
 }
 const queue=[],seen=new Set();
 for(const row of rowsFor()){
  const v=row.uri===uri?pick:listenVariant(row);
  if(listenable(v)&&!seen.has(row.uri)){seen.add(row.uri);queue.push(listenItem(row,v))}
 }
 let index=uri?queue.findIndex(t=>t.id===uri):0;
 // Карточку также можно открыть с флажка, даже если строка вне активного фильтра.
 if(index<0&&candidate&&!candidate.blocked&&listenable(pick)){
  queue.length=0;queue.push(listenItem(candidate,pick));index=0
 }
 if(!queue[index]){info('В этом списке пока нет файлов для прослушивания.');return}
 await startMix(queue,index,true)
}
function locateReplacement(t,explicit){
 const row=known.get(t.id);
 if(!row||!queueItemAvailable(t))return;
 if(!explicit&&(mix.active||!sameListenView(t)||openFiles||document.activeElement?.matches?.('#rpl-room input')))return;
 if(!room.isConnected)openRoom('');
 if(explicit){
  mix.active=false;closeMixMenu();openFiles=null;
  tab=t.tab;filter=t.filter;
  if(!rowsFor().some(r=>r.uri===t.id)){tab='all';filter=''}
 }
 selected=t.id;variant=row.variants.findIndex(v=>v.id===t.replacement.id);
 if(explicit)detail=false;
 showRoom(true);
 $('.entry.now',room)?.scrollIntoView?.({block:'nearest'})
}
function renderRows(){
 const arr=rowsFor();
 if(!arr.some(t=>t.uri===selected)&&(!selected||!detail)){
  selected=arr[0]?.uri||'';variant=0
 }
 const html=arr.map(t=>{
  const v=listenVariant(t);
  return '<div class="entry'+(t.uri===selected?' active':'')+'" data-entry="'+text(t.uri)+'">'+btn('pick:'+t.uri,
  '<span class="row">'+art(t)+'<span class="grow"><b class="cut">'+text(t.title)+'</b><span class="cut muted">'+text(t.artist)+'</span></span></span>'+
  '<span class="reason cut">'+text(t.reason)+'</span><span class="status row '+t.status+'">'+icon(statIcons[t.status],16)+
  (t.error?'Ошибка':t.stale?'Обновлено':t.status==='warn'?'В базе':statuses[t.status])+'</span>'+icon('right',15),
  'grid entry-pick',t.artist+' — '+t.title)+
  (v?btn('listen:'+t.uri,icon('play',18,true),'entry-listen','Слушать «'+t.title+'»'):'')+'</div>'
 }).join('');
 $('.entries',room).innerHTML=html||'<div class="empty">'+(offline?'Служба замен недоступна.':!state.size?'Жду данные Spotify…':'В этой группе нет треков.')+'</div>';
 $('.listen-start',room).disabled=!arr.some(listenVariant);
 syncMixControls()
}
function sourceSummary(){
 const sources=Object.entries(state.sources||{}).map(([k,s])=>
  '<div class="sourceLine"><b>'+text(sourceNames[k]||k)+'</b> · '+(s.count??'—')+
  (s.error?' · <span class="amber">'+text(s.error)+'</span>':' · в порядке')+
  '<br>Успешная проверка · '+(s.checked?date(s.checked):'ещё не было')+
  (s.added||s.removed?' · +'+s.added+' / −'+s.removed:'')+(s.changed?' · изменено '+s.changed:'')+'</div>').join('');
 const active=state.catalogSource==='s3'?'S3':state.sources?.s3?.error?'GitHub (резерв)':'GitHub';
 const title=offline?'Нет связи со службой':state.refreshing?'Идёт проверка…':(state.failed?'Проверка неполная':'Источники и обновления')+' · '+active+' · '+(state.count||0).toLocaleString('ru-RU');
 return '<details class="sources" '+(state.failed||$('.sources',room)?.open?'open':'')+'><summary>'+title+'</summary>'+
  text(state.refreshError||'')+sources+'</details>'
}
function showRoom(keep){
 if(mix.active){
  if(mix.version!==state.mixVersion&&!offline)loadMix();
  return
 }
 room.classList.remove('mix','folded');
 const scroll=keep?$('section',room)?.scrollTop:0,aside=keep?$('aside',room)?.scrollTop:0;
 const input=$('section input',room),isTyping=input&&document.activeElement===input;
 const fileFocus=openFiles&&document.activeElement===$('aside input',room);
 const checked=state.checked?date(state.checked):'ожидает проверки';
 room.innerHTML='<section><div class="row head">'+btn('listen',icon('play',22,true),'listen-start','Слушать замены')+'<div class="grow"><h1>Замены</h1><div class="hint">Отмеченные и недоступные треки</div></div>'+btn('mix:open',icon('spark',16)+'<span>Рекомендации</span>','chip on mix-open','Рекомендации')+small('search','search','Поиск')+small('refresh','refresh','Проверить обновления базы')+small('exit','close','Закрыть замены')+'</div>'+
 sourceSummary()+'<div class="row filters">'+Object.keys(statuses).map(k=>btn('tab:'+k,statuses[k]+' <b>'+(k==='all'?state.rows.length:state.rows.filter(t=>k==='warn'?t.record:t.status===k).length)+'</b>','chip '+(tab===k?'on':''))).join('')+'</div>'+
 '<input aria-label="Поиск по заменам" placeholder="Трек, исполнитель или альбом" value="'+text(filter)+'" '+(filter||isTyping?'':'hidden')+'>'+
 '<div class="grid columns"><span>Название</span><span class="reason">Причина</span><span>Статус</span><span></span></div><div class="entries"></div>'+
 '<div class="about">F_ckCensor · '+catalogName(state.catalogSource)+' · '+(state.count||0)+' записей · хранилищ GitHub '+(state.stores||0)+'<br>Последняя проверка · '+checked+
 '<br>Медиатека Spotify · '+(state.size||0)+' треков. Локальных файлов · '+(state.local||0)+'.</div></section><aside></aside>';
 const search=$('input',room);
 search.oninput=()=>{openFiles=null;detail=false;filter=search.value;renderRows();renderPanel();position()};
 renderRows();renderPanel();position();
 $('section',room).scrollTop=scroll||0;$('aside',room).scrollTop=aside||0;
 if(fileFocus)$('aside input',room)?.focus();
 if(isTyping){search.focus();search.setSelectionRange(filter.length,filter.length)}
}
// «Для тебя» работает отдельно от выбора версии, отметок и очереди замен.
icons.spark='M10 3c1 6 3 8 9 9-6 1-8 3-9 10C9 15 7 13 1 12c6-1 8-3 9-9ZM19 2v5M16.5 4.5h5';
icons.plus='M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20M12 7v10M7 12h10';
icons.library='M4 4v16M9 4v16M14 4l6 15';
icons.shuffle='M3 6h2c6 0 7 12 13 12h3M18 15l3 3-3 3M3 18h2c2 0 3-1 5-3.5M14 9c1-2 2-3 4-3h3m-3-3 3 3-3 3';
icons.more='M4 12h.2M12 12h.2M20 12h.2';
icons.order='M3 5h1M3 12h1M3 19h1M8 5h13M8 12h13M8 19h13';
icons.previous='M5 5v14M19 5 8 12l11 7z';
icons.forward='M19 5v14M5 5l11 7-11 7z';
icons.volume='M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6M19 6q6 6 0 12';
const mix={active:false,loading:false,version:-1,rows:[],examples:{},total:0,hidden:new Set(),saved:new Set(),available:new Set(),
 page:0,query:'',scope:'all',selected:'',covers:new Map(),pending:new Set(),menu:'',order:'frequency',shuffled:null,session:null};
const mixBar=element('rpl-mix-player');
const mixSize=30;
const mixLabel=t=>t.artist+' — '+t.title;
const mixCount=n=>n.toLocaleString('ru-RU')+' '+(n%100>=11&&n%100<=14?'треков':n%10===1?'трек':[2,3,4].includes(n%10)?'трека':'треков');
const mixDuration=t=>t.ms||mix.covers.get(t.id)?.ms||0;
const mixSorts={frequency:'По числу треков',artist:'По исполнителю',title:'По названию',newcomers:'Сначала новые имена',duets:'Сначала дуэты'};
const mixScopes={all:'Для тебя',saved:'Избранное',hidden:'Скрытые'};
const mixCollator=new Intl.Collator('ru',{sensitivity:'base',numeric:true});
const mixKey=s=>normKey(s).replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function mixTracks(){
 const words=normKey(mix.query).split(' ').filter(Boolean);
 const result=mix.rows.filter(t=>{
  if(mix.scope==='saved')return mix.saved.has(t.id);
  if(mix.scope==='hidden')return mix.hidden.has(t.id);
  return !mix.hidden.has(t.id)
 }).filter(t=>!words.length||words.every(w=>normKey(mixLabel(t)).includes(w)));
 if(mix.shuffled)return result.sort((a,b)=>(mix.shuffled.get(a.id)??Infinity)-(mix.shuffled.get(b.id)??Infinity));
 const cmp=mixCollator.compare;
 if(mix.order==='artist')result.sort((a,b)=>cmp(a.artist,b.artist)||cmp(a.title,b.title));
 if(mix.order==='title')result.sort((a,b)=>cmp(a.title,b.title)||cmp(a.artist,b.artist));
 if(mix.order==='newcomers')result.sort((a,b)=>a.n-b.n);
 if(mix.order==='duets')result.sort((a,b)=>b.common-a.common);
 return result
}
function shuffleMix(){
 if(mix.shuffled){mix.shuffled=null;return}
 const ids=mix.rows.map(t=>t.id);
 for(let i=ids.length-1;i>0;i--){
  const j=Math.floor(Math.random()*(i+1));[ids[i],ids[j]]=[ids[j],ids[i]]
 }
 mix.shuffled=new Map(ids.map((id,i)=>[id,i]))
}
async function loadMix(){
 if(mix.loading)return;
 mix.loading=true;
 try{
  const result=await request('recommendations');
  mix.rows=result.rows;mix.total=result.total;mix.examples=result.examples;mix.catalogSource=result.catalogSource;
  mix.hidden=new Set(result.hidden);mix.saved=new Set(result.saved);mix.available=new Set(result.available);
  mix.version=result.version;
  if(mix.session)updateMixQueue();
  if(mix.active)drawMix(true)
 }catch(e){
  if(mix.active)warn('Не удалось обновить рекомендации. Проверь связь со службой замен.');
  diag('Рекомендации '+e.name)
 }finally{mix.loading=false}
}
function mixArt(t,large=false){
 const url=mix.covers.get(t.id)?.cover;
 if(url)return '<img class="tile" alt="" loading="lazy" src="'+text(url)+(large?'400x400':'100x100')+'">';
 const color=(Number(t.id)%357)||145;
 return '<span class="tile mix-letter" style="--h:'+color+'">'+text(t.artist[0].toUpperCase())+'</span>'
}
async function mixCovers(tracks){
 const ids=tracks.map(t=>t.id).filter(k=>!mix.covers.has(k)&&!mix.pending.has(k));
 if(!ids.length)return;
 ids.forEach(k=>mix.pending.add(k));
 try{
  const covers=await request('mixCovers',{ids});
  for(const k of ids)if(covers[k])mix.covers.set(k,covers[k]);
  const now=mix.session?.track;
  if(now&&covers[now.id]&&mixBar.isConnected)$('.mix-cover',mixBar).innerHTML=mixArt(now);
  if(!mix.active)return;
  for(const el of $$('[data-mix-cover]',room)){
   const k=el.dataset.mixCover;
   if(!covers[k])continue;
   const t=mix.rows.find(v=>v.id===k);
   if(t)el.innerHTML=mixArt(t,el.classList.contains('large'))
  }
  for(const el of $$('[data-mix-time]',room)){
   const ms=covers[el.dataset.mixTime]?.ms;
   if(ms)el.textContent=stamp(ms)
  }
 }catch(e){diag('Обложки рекомендаций '+e.name)}
 finally{ids.forEach(k=>mix.pending.delete(k))}
}
function mixRow(t,index){
 const duration=mixDuration(t),id=t.id,available=mix.available.has(id);
 const meter=Array.from({length:9},(_,j)=>'<i'+(j<Math.floor(t.n*9/Math.max(1,mix.rows[0]?.n||1))?' class="lit"':'')+'></i>').join('');
 const remove=mix.hidden.has(id)?small('mix:hide:'+id,'refresh','Вернуть в подборку','mix-control'):
  small('mix:hide:'+id,'close','Скрыть из рекомендаций','mix-control');
 const save=mix.saved.has(id)?small('mix:save:'+id,'tick','Убрать из избранного замен','mix-control green'):
  small('mix:save:'+id,'plus','В избранное замен','mix-control');
 return '<div class="mix-item'+(id===mix.selected?' active':'')+'" data-mix-id="'+id+'">'+
  btn((available?'mix:play:':'mix:pick:')+id,'<span>'+(index+1)+'</span>'+icon(available?'play':'right',15,available),'mix-number',available?'Слушать замену':'Как подключить файл')+
  btn('mix:pick:'+id,'<span data-mix-cover="'+id+'">'+mixArt(t)+'</span><span class="grow"><b class="cut">'+text(t.title)+'</b><span class="cut muted">'+text(t.artist)+'</span></span>'+(available?'<span class="green">'+icon('song',15)+'</span>':''),'mix-track',mixLabel(t))+
  '<span class="mix-freq"><span>'+meter+'</span>'+(t.n?mixCount(t.n):'Новый артист')+'</span>'+remove+save+
  '<span class="mix-time" '+(duration?'':'data-mix-time="'+id+'"')+'>'+(duration?stamp(duration):'—')+'</span>'+
  small('mix:pick:'+id,'right','Почему этот трек')+'</div>'
}
function mixInfo(t){
 const panel=$('aside',room);
 panel.innerHTML='<div class="row panelHead"><h2 class="grow">Почему этот трек</h2>'+small('mix:back','close','Свернуть подробности')+'</div>';
 if(!t){syncMixControls();return}
 const samples=mix.examples[t.lead]||[];
 const artist=t.artist.split(/, | & | feat\.? | ft\.? | × /i).find(a=>mixKey(a)===t.lead)||t.lead;
 const reason=t.n?'У тебя '+mixCount(t.n)+' с '+text(artist):'Новый артист для тебя';
 panel.innerHTML+='<div data-mix-cover="'+t.id+'" class="large">'+mixArt(t,true)+'</div>'+
  '<div><h3>'+text(t.title)+'</h3><div class="desc">'+text(t.artist)+'</div></div>'+
  '<div class="box mix-reason"><b class="row">'+icon('library',18)+reason+'</b>'+
  (t.common?'<p>Совместных треков этих артистов в медиатеке — '+t.common+'.</p>':'')+
  samples.map(s=>'<div class="row">'+art(s)+'<span class="grow"><b class="cut">'+text(s.title)+'</b><span class="muted cut">'+text(s.artist)+'</span></span><span class="green">'+icon('tick',16)+'</span></div>').join('')+'</div>'+
  '<div class="row muted">'+icon('song',17)+'F_ckCensor · '+catalogName(mix.catalogSource)+' · '+text(t.id)+'</div>'+
  (mix.available.has(t.id)?btn('mix:play:'+t.id,icon('play',16,true)+'Слушать замену','pill mix-listen'):
   '<div class="message">Добавь свою запись в папку music на рабочем столе. Подойдёт имя «'+text(t.id)+'.mp3» или «Исполнитель — Название». Подпапки тоже проверяются.</div>');
 syncMixControls()
}
function mixMenu(type){
 const sort=type==='sort',list=sort?mixSorts:mixScopes;
 const current=sort?(mix.shuffled?'':mix.order):mix.scope;
 return '<div class="mix-anchor">'+(sort?
  btn('mix:menu:sort',(mix.shuffled?'Вперемешку':mixSorts[mix.order])+icon('order',19),'mix-sort','Порядок треков'):
  btn('mix:menu:scope',icon('more',23),'mix-more','Разделы, избранное и скрытые'))+
  '<div class="mix-popup '+type+'" hidden>'+Object.entries(list).map(([k,label])=>
   btn('mix:'+type+':'+k,text(label)+(k===current?icon('check',16):''),k===current?'green':'')).join('')+'</div></div>'
}
function closeMixMenu(){
 mix.menu='';
 for(const menu of $$('.mix-popup',room))menu.hidden=true
}
document.addEventListener('pointerdown',e=>{if(mix.menu&&!e.target?.closest?.('.mix-anchor'))closeMixMenu()},true);
function drawMix(keep=false){
 closeMixMenu();
 const scroll=keep?$('.mix-lines',room)?.scrollTop:0;
 const tracks=mixTracks(),last=Math.max(0,Math.ceil(tracks.length/mixSize)-1);
 mix.page=Math.min(last,mix.page);
 const offset=mix.page*mixSize,page=tracks.slice(offset,offset+mixSize);
 const selectedTrack=page.find(t=>t.id===mix.selected)||page[0];
 mix.selected=selectedTrack?.id||'';
 room.classList.add('mix');
 const old=$('.mix-query',room),typing=old&&document.activeElement===old,caret=old?.selectionStart;
 const hint={all:'Треки из каталога замен',saved:'Твои сохранённые замены',hidden:'Здесь можно вернуть трек в подборку'};
 room.innerHTML='<section><div class="row mix-head">'+btn('mix:return',icon('flag',16)+'Замены','chip')+
  btn('mix:open',icon('spark',16)+'Рекомендации','chip on')+'<span class="grow"></span>'+
  (tracks.length?'<span class="muted">'+(offset+1)+'–'+(offset+page.length)+' из '+tracks.length.toLocaleString('ru-RU')+'</span>':'')+
  small('mix:prev','left','Предыдущая страница')+small('mix:next','right','Следующая страница')+small('exit','close','Закрыть')+'</div>'+
  '<div class="mix-hero"><h1>'+mixScopes[mix.scope]+'</h1><div class="hint">'+hint[mix.scope]+'</div>'+
  '<div class="hint">'+mixCount(tracks.length)+' · F_ckCensor · '+catalogName(mix.catalogSource)+'</div>'+
  '<div class="mix-stack">'+[page[2],page[4],page[0]].filter(Boolean).map(t=>'<span class="large" data-mix-cover="'+t.id+'">'+mixArt(t,true)+'</span>').join('')+'</div></div>'+
  '<div class="row mix-tools">'+btn('mix:start',icon('play',21,true),'mix-start','Включить доступные записи по порядку')+
  btn('mix:shuffle',icon('shuffle',25),'mix-shuffle'+(mix.shuffled?' green':''),mix.shuffled?'Вернуть сортировку':'Перемешать всю подборку')+
  mixMenu('scope')+'<span class="grow"></span>'+small('mix:search','search','Найти трек в рекомендациях')+mixMenu('sort')+'</div>'+
  '<input class="mix-query" placeholder="Исполнитель или трек" aria-label="Поиск по рекомендациям" value="'+text(mix.query)+'" '+(typing||mix.query?'':'hidden')+'>'+
  '<div class="mix-lines"><div class="mix-item mix-cols"><span>#</span><span>Название</span><span class="mix-freq">У тебя</span><span></span><span></span><span class="mix-time">'+icon('clock',16)+'</span><span></span></div>'+
  (page.map((t,i)=>mixRow(t,offset+i)).join('')||'<div class="empty">'+(mix.version<0?'Загружаю рекомендации…':mix.query?'Совпадений нет.':'Здесь пока нет треков.')+'</div>')+'</div></section><aside></aside>';
 $('[data-rpl="mix:prev"]',room).disabled=mix.page===0;
 $('[data-rpl="mix:next"]',room).disabled=mix.page>=last;
 const input=$('.mix-query',room);
 input.oninput=()=>{mix.query=input.value;mix.page=0;detail=false;drawMix()};
 if(typing){input.focus();input.setSelectionRange(caret,caret)}
 $('.mix-lines',room).scrollTop=scroll||0;
 if(!page.length)detail=false;
 $('.mix-start',room).disabled=!tracks.some(t=>mix.available.has(t.id))&&(!mix.session||!!mix.session.track.replacement);
 mixInfo(selectedTrack);position();mixCovers(page)
}
// У рекомендаций нет URI Spotify. Очередь и звук остаются в расширении.
// Подмена состояния PlayerAPI для таких записей ломает штатные панели Spotify.
function mixPlaylist(){
 return mixTracks().filter(t=>mix.available.has(t.id))
}
function updateMixQueue(tracks){
 const s=mix.session;if(!s||s.track.replacement)return;
 tracks=tracks||mixPlaylist();
 const i=tracks.findIndex(t=>t.id===s.track.id);
 if(i<0){
  // При скрытии текущая запись доигрывает. Фильтр просмотра не заменяет очередь.
  s.queue=s.queue.filter(t=>t.id===s.track.id||(!mix.hidden.has(t.id)&&mix.available.has(t.id)));
  s.index=s.queue.findIndex(t=>t.id===s.track.id)
 }else{s.queue=tracks;s.index=i}
 syncMixControls()
}
function syncMixControls(){
 const s=mix.session,rep=s?.track.replacement,id=rep?null:s?.track.id,playing=!!s&&!s.paused;
 function set(el,on,size,label=''){
  if(!el)return;
  const title=on?'Пауза':label||'Воспроизвести';
  if(el.dataset.state===title)return;
  el.dataset.state=el.title=title;el.setAttribute('aria-label',title);
  el.setAttribute('aria-pressed',String(on));
  const tag=icon(on?'pause':'play',size,true);
  if(el.classList.contains('mix-number'))$('svg',el).outerHTML=tag;
  else el.innerHTML=tag+(el.classList.contains('mix-listen')||el.classList.contains('listen-full')?title:'')
 }
 if(mix.active&&room.isConnected){
  set($('.mix-start',room),playing&&!rep,21);
  for(const row of $$('.mix-item[data-mix-id]',room)){
   const current=row.dataset.mixId===id;
   row.classList.toggle('now',current);
   if(mix.available.has(row.dataset.mixId))set($('.mix-number',row),current&&playing,15)
  }
  set($('.mix-listen',room),playing&&mix.selected===id,16,'Слушать замену')
 }else if(room.isConnected){
  const start=$('.listen-start',room);
  set(start,playing&&sameListenView(s?.track),22,start?.disabled?'В списке нет сохранённых аудиофайлов':'Слушать замены');
  for(const row of $$('.entry[data-entry]',room)){
   const current=rep?.uri===row.dataset.entry;
   row.classList.toggle('now',current);
   const control=$('.entry-listen',row);
   if(control){
    if(!control.dataset.label)control.dataset.label=control.title;
    set(control,current&&playing,18,control.dataset.label)
   }
  }
  set($('.listen-full',room),playing&&rep?.uri===selected&&rep?.id===listenPanelVariant(selectedRow())?.id,16,'Слушать целиком')
  refreshPanelTransport();
 }
 if(!s||!mixBar.isConnected)return;
 set($('.mix-toggle',mixBar),playing,17);
 $('.mix-index',mixBar).textContent=(s.index+1)+' / '+s.queue.length;
 $('.mix-forward',mixBar).disabled=s.index>=s.queue.length-1;
 $('.mix-seek',mixBar).disabled=!s.player;
 mixProgress(s)
}
function mixProgress(s){
 if(!mixBar.isConnected)return;
 const a=s.player,t=a?.currentTime||0,d=a?.duration||mixDuration(s.track)/1000;
 const slider=$('.mix-seek',mixBar);
 slider.max=d||1;slider.value=t;
 slider.style.setProperty('--pos',(d?t*100/d:0)+'%');
 $('.mix-elapsed',mixBar).textContent=a?stamp(t*1000):'…';
 $('.mix-length',mixBar).textContent=d?stamp(d*1000):'—'
}
function mixVolume(){
 return clamp(engine.userVol??engine.pb?.__volume??P.getVolume?.()??1)
}
function showMixBar(s){
 const t=s.track;
 mixBar.innerHTML=btn('mix:locate','<span class="mix-cover">'+(t.replacement?art(t):mixArt(t))+'</span><span class="grow"><b class="cut">'+text(t.title)+'</b><span class="cut muted">'+text(t.artist)+'</span></span>','mix-current',mixLabel(t))+
  '<div class="mix-transport"><div class="row">'+small('mix:previous','previous','Предыдущий трек')+btn('mix:toggle','','mix-toggle')+small('mix:forward','forward','Следующий трек','mix-forward')+'</div>'+
  '<div class="row"><time class="mix-elapsed"></time><input type="range" min="0" step="0.1" class="mix-seek" aria-label="Позиция в треке"><time class="mix-length"></time></div></div>'+
  '<div class="row mix-right"><span class="mix-index"></span>'+icon('volume',17)+'<input type="range" min="0" max="1" step="0.01" class="mix-volume" aria-label="Громкость плеера">'+small('mix:stop','close','Остановить и вернуться к плееру Spotify')+'</div>';
 const volume=$('.mix-volume',mixBar);
 volume.value=s.volume;
 volume.oninput=()=>{s.volume=Number(volume.value);if(s.player)s.player.volume=volumeGain(s.volume)};
 $('.mix-seek',mixBar).oninput=e=>{
  if(!s.player)return;
  s.player.currentTime=Number(e.target.value);s.ended=false;mixProgress(s)
 };
 if(!mixBar.isConnected)document.body.append(mixBar);
 syncMixControls()
}
function stopMix(){
 const s=mix.session;if(!s)return;
 mix.session=null;s.player?.close();mixBar.remove();syncMixControls()
}
function toggleMix(){
 const s=mix.session;if(!s)return;
 if(s.ended)return startMix(s.queue,0,followsQueue(s.track));
 s.paused=!s.paused;
 if(s.paused)s.player?.pause();else s.player?.play();
 syncMixControls()
}
function followsQueue(t){
 if(t.replacement)return !mix.active&&selected===t.id&&!openFiles&&listenPanelVariant(selectedRow())?.id===t.replacement.id;
 return mix.active&&mix.selected===t.id&&!mix.menu&&!document.activeElement?.matches?.('.mix-query')
}
function stepMix(dir,auto=false){
 const s=mix.session;if(!s)return;
 if(dir<0&&(s.index===0||s.player?.currentTime>3)){
  if(s.player)s.player.currentTime=0;
  s.ended=false;mixProgress(s);return
 }
 let i=s.index+dir;
 while(s.queue[i]&&!queueItemAvailable(s.queue[i]))i+=dir;
 if(s.queue[i])return startMix(s.queue,i,followsQueue(s.track));
 if(auto){s.paused=s.ended=true;syncMixControls()}
}
function locateMix(explicit=true){
 const t=mix.session?.track;if(!t)return;
 if(t.replacement)return locateReplacement(t,explicit);
 if(!room.isConnected)openRoom('');
 let i=mixTracks().findIndex(r=>r.id===t.id);
 if(i<0&&!explicit)return;
 if(i<0){
  mix.query='';mix.scope=mix.hidden.has(t.id)?'hidden':'all';
  i=mixTracks().findIndex(r=>r.id===t.id)
 }
 if(i<0)return;
 const page=Math.floor(i/mixSize),keep=mix.active&&page===mix.page;
 mix.active=true;detail=false;mix.page=page;mix.selected=t.id;
 drawMix(keep);$('.mix-item.now',room)?.scrollIntoView({block:'nearest'})
}
async function startMix(queue,index,follow=false,startAtMs=0){
 const track=queue[index];
 if(!track||!queueItemAvailable(track))return;
 const originLabel=track.replacement?'Замены':'Рекомендации';
 if(!engine.ready){warn('Плеер ещё запускается. Попробуй через секунду.');return}
 if(!isLocalOutput()){warn('Выбери этот компьютер в меню устройств Spotify.');return}
 const prior=mix.session;
 const s={track,queue,index,player:null,paused:false,ended:false,volume:prior?.volume??mixVolume(),starting:true,startAtMs};
 try{
  if(job)stopPreview(true);
  if(virtual.active)leaveVirtualSession();
  prior?.player?.close();
  mix.session=s;
  engine.load++;engine.uri=null;engine.key='';
  audio?.close();audio=null;releaseEngineVolume();
  s.origin=nativeState()?.item?.uri;
  showMixBar(s);
  if(follow&&room.isConnected)locateMix(false);
  if(!track.replacement)mixCovers([track]);
  // Ждём реальной паузы. Запоздалый ответ от прежнего трека игнорируется.
  if(!nativePaused()){
   await engine.api.pause();
   for(let i=0;i<25&&mix.session===s&&!nativePaused();i++)await sleep(40)
  }
  if(mix.session!==s)return;
  if(!nativePaused()||nativeState()?.item?.uri!==s.origin)throw Error('Spotify не встал на паузу');
  s.starting=false;
  const raw=track.replacement?await request('listenAudio',track.replacement,true):
   await request('mixAudio',{id:track.id},true);
  if(mix.session!==s)return;
  const ctx=getAudioContext(),buffer=await ctx.decodeAudioData(raw);
  if(mix.session!==s)return;
  if(!nativePaused()||nativeState()?.item?.uri!==s.origin){stopMix();return}
  const a=s.player=bufferPlayer(buffer,volumeGain(s.volume));
  a.currentTime=Math.min(s.startAtMs/1000,Math.max(0,buffer.duration-.1));
  a.onended=()=>{if(mix.session===s)stepMix(1,true)};
  if(!s.paused)a.play();
  syncMixControls();
  diag(originLabel+'. Загружен трек '+track.id+', позиция '+(index+1)+' из '+queue.length+', длительность '+Math.round(buffer.duration)+' с.')
 }catch(e){
  if(mix.session!==s)return;
  stopMix();
  const reason=explainAudio(e);
  diag(originLabel+'. Ошибка запуска '+track.id+' '+reason);
  warn('Не удалось включить «'+track.title+'». '+reason)
 }
}
async function playMix(id){
 const s=mix.session;
 if(s&&!s.track.replacement&&(!id||s.track.id===id)&&!s.ended)return toggleMix();
 const tracks=mixPlaylist(),index=id?tracks.findIndex(t=>t.id===id):0;
 if(!tracks[index]){
  info('В этой подборке пока нет подключённых записей.');return
 }
 await startMix(tracks,index,true)
}
async function mixAction(action,id){
 if(action==='toggle')return toggleMix();
 if(action==='stop')return stopMix();
 if(action==='previous'||action==='forward')return stepMix(action==='previous'?-1:1);
 if(action==='locate')return locateMix();
 if(action==='open'){
  if(!mix.active){stopPreview(true);openFiles=null;mix.active=true;detail=false;drawMix()}
  await loadMix();return
 }
 if(!mix.active)return;
 if(action==='return'){mix.active=false;detail=false;closeMixMenu();showRoom(false);return}
 if(action==='back'){detail=false;room.classList.add('folded');position();return}
 if(action==='search'){const el=$('.mix-query',room);el.hidden=false;el.focus();return}
 if(action==='menu'){
  const open=mix.menu!==id;closeMixMenu();
  if(open){mix.menu=id;$('.mix-popup.'+id,room).hidden=false}
  return
 }
 if(['scope','sort','shuffle','next','prev'].includes(action)){
  if(action==='scope'){mix.scope=id;mix.query=''}
  if(action==='sort'){mix.order=id;mix.shuffled=null}
  if(action==='shuffle')shuffleMix();
  mix.page=action==='next'?mix.page+1:action==='prev'?Math.max(0,mix.page-1):0;
  if((action==='sort'||action==='shuffle')&&mix.session)updateMixQueue();
  detail=false;drawMix();return
 }
 if(action==='start'||action==='play')return playMix(id);
 const t=mix.rows.find(t=>t.id===id);
 if(!t)return;
 if(action==='pick'){
  room.classList.remove('folded');mix.selected=id;detail=true;
  for(const row of $$('.mix-item[data-mix-id]',room))row.classList.toggle('active',row.dataset.mixId===id);
  mixInfo(t);$('aside',room).scrollTop=0;position();return
 }
 if(action!=='save'&&action!=='hide')return;
 const save=action==='save',field=save?'saved':'hidden',on=!mix[field].has(id);
 try{
  const result=await request(save?'mixSave':'mixHide',{id,[action]:on});
  mix[field]=new Set(result[field]);
  if(mix.session)updateMixQueue();
  if(mix.active){
   detail=false;drawMix(true);
   info(save?(on?'Добавлено в избранное замен':'Убрано из избранного замен'):(on?'Трек скрыт из подборки':'Трек возвращён в подборку'))
  }
 }catch(e){diag('Рекомендации '+action+' '+e.name);warn('Не удалось сохранить изменение в рекомендациях.')}
}

function bounds(t,ms){
 const point=Math.max(0,Math.min(ms||Infinity,t.mark??Math.min(30000,(ms||60000)*.3)));
 const start=Math.max(0,Math.min(point-6000,(ms||Infinity)-12000));
 return {point,start,end:Math.min(start+12000,ms||Infinity)}
}
icons.spotify='M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M6 9c4-1.6 8.5-1.1 12 1M7 12.5c2.8-1 6.4-.8 9.5.8M8 16c2.6-.7 5-.5 7 .5';
icons.cloud='M9 17V9a5.6 5.6 0 0 1 10 1.8 3.2 3.2 0 1 1 .8 6.2Zm-3 0v-7m-2 7v-5m-2 5v-3';
icons.file='M12 16V3M7 8l5-5 5 5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4';
icons.versions='M3 5h18M3 11h10M3 17h7m8 1V9l4-1M18 18a2.6 2.3 0 1 1-5.2 0 2.6 2.3 0 1 1 5.2 0';
icons.back10='M4 9a9 9 0 1 1-.7 6M4 3.5V9h5.5m-2 2.5 2-1.5v5.5m3-4a2 2 0 0 1 4 0v2a2 2 0 0 1-4 0Z';
icons.next10='M20 9a9 9 0 1 0 .7 6M20 3.5V9h-5.5m-7 2.5 2-1.5v5.5m3-4a2 2 0 0 1 4 0v2a2 2 0 0 1-4 0Z';

function panelVersions(t){
 const counts=new Map(),totals=new Map();
 for(const v of t.variants)totals.set(v.source,(totals.get(v.source)||0)+1);
 return [{index:-1,title:'Spotify',icon:'spotify',ms:t.ms},...t.variants.map((v,index)=>{
  const count=(counts.get(v.source)||0)+1;
  counts.set(v.source,count);
  const number=totals.get(v.source)>1?count:0;
  const glyph=v.kind==='local'?'file':v.kind==='fcensor'?'bars':v.source==='SoundCloud'?'cloud':v.source==='Spotify'?'spotify':'link';
  return {index,title:v.source+(number?' '+number:''),icon:glyph,number,ms:v.ms,v}
 })]
}
function panelBadge(entry){
 return '<span class="version-icon '+entry.icon+'">'+icon(entry.icon,18,entry.icon==='cloud')+'</span>'
}
function panelTabs(entries){
 const active=entries.find(entry=>entry.index===variant)||entries[0];
 const overflow=entries.length>4;
 // Spotify и активный вариант остаются под рукой, остальные доступны в полном списке.
 const visible=overflow?entries.filter(entry=>entry.index===-1||entry===active||entry===entries.find(item=>item.index>=0&&item!==active)):entries;
 return '<div class="version-tabs" role="group" aria-label="Версии трека">'+visible.map(entry=>{
  const on=entry===active;
  return '<button type="button" class="version-tab'+(on?' on':'')+'" data-rpl="version:'+entry.index+'" aria-pressed="'+on+'" aria-label="'+text(entry.title)+'" title="'+text(entry.title)+'">'+
   panelBadge(entry)+(on||entries.length===2?'<span class="cut">'+text(entry.title)+'</span>':entry.number||'')+'</button>'
 }).join('')+(overflow?btn('panelVersions','+'+(entries.length-visible.length),'version-more','Показать все версии'):'')+'</div>'
}
function panelTransport(t){
 const v=selectedVariant(),candidate=listenPanelVariant(t),original=variant===-1;
 const session=mix.session,rep=session?.track.replacement;
 const replacement=rep?.uri===t.uri&&rep.id===candidate?.id&&session;
 const native=original&&job?.kind==='original'&&job.uid===t.uri&&job;
 const duration=(replacement?.player?.duration||0)*1000||(original?t.ms:(candidate?.ms||v?.ms||t.ms));
 const fallback=panelCue.uri===t.uri?panelCue.position:bounds(t,duration).point;
 const position=clamp(replacement?.player?replacement.player.currentTime*1000:native?.started?nativePosMs():fallback,0,duration||0);
 return {
  duration,position,replacement,native,
  playable:original?t.playable:listenable(candidate),
  playing:!!((replacement&&!replacement.paused)||(native&&(native.loading||!nativePaused())))
 }
}
function refreshPanelTransport(){
 if(!room.isConnected||mix.active)return;
 const t=selectedRow(),slider=$('.version-seek',room);
 if(!t||!slider)return;
 const {duration,position,playing,playable}=panelTransport(t);
 slider.max=duration||1;slider.value=position;slider.disabled=!playable||!duration;
 slider.setAttribute('aria-valuetext',stamp(position));
 const wave=slider.parentElement;if(!wave)return;
 const bars=$('.version-bars',wave);if(!bars)return;
 const pct=duration?position*100/duration:0;
 wave.style.setProperty('--progress',pct+'%');
 const positionInBars=Math.round(pct*bars.children.length/100);
 if(bars.dataset.position!==String(positionInBars)){
  bars.dataset.position=positionInBars;
  Array.from(bars.children).forEach((bar,index)=>bar.classList.toggle('played',index<positionInBars))
 }
 $('.version-elapsed',room).textContent=stamp(position);
 $('.version-length',room).textContent=duration?stamp(duration):'—';
 const play=$('.version-play',room),label=playing?'Пауза':'Воспроизвести';
 play.disabled=!playable;
 for(const skip of $$('.version-transport .small',room))skip.disabled=!playable;
 if(play.title!==label){
  play.title=label;play.setAttribute('aria-label',label);
  play.innerHTML=icon(playing?'pause':'play',27,true)
 }
}
function seekPanel(t,ms){
 const {duration,replacement,native}=panelTransport(t);
 const position=clamp(ms,0,Math.max(0,(duration||0)-100));
 panelCue={uri:t.uri,position};
 if(replacement){
  replacement.startAtMs=position;
  if(replacement.player){replacement.player.currentTime=position/1000;replacement.ended=false}
 }
 if(native){
  native.position=position;
  if(native.started){
   engine.nativeSeekTo?.(position)?.catch(e=>diag('Перемотка в панели замен '+e.name))
  }
 }
 refreshPanelTransport()
}
async function togglePanelPlayback(t){
 if(!engine.ready){info('Плеер ещё запускается.');return}
 const {playable,position,replacement,native}=panelTransport(t);
 if(!playable)return;
 panelCue={uri:t.uri,position};
 if(native){
  if(native.loading){stopPreview(true);return}
  if(nativePaused())await engine.nativeResume?.();
  else await engine.nativePause?.();
  refreshPanelTransport();return
 }
 if(replacement&&!replacement.ended)return toggleMix();
 if(variant===-1){
  stopMix();stopPreview(true);
  if(virtual.active)leaveVirtualSession();
  await startOriginalPreview(t,null,Math.min(position,Math.max(0,(t.ms||0)-100)));
  return
 }
 const candidate=listenPanelVariant(t);
 await startMix([listenItem(t,candidate)],0,false,replacement?.ended?0:position)
}
async function switchPanelVersion(t,index){
 if(!t||index< -1||index>=t.variants.length)return;
 const transport=panelTransport(t);
 const shouldPlay=transport.playing&&index!==variant;
 panelCue={uri:t.uri,position:transport.position};
 panelMenu='';
 if(index!==variant){
  if(transport.native)stopPreview(true);
  if(transport.replacement)stopMix();
  variant=index;
 }
 renderPanel();
 if(shouldPlay)await togglePanelPlayback(t)
}
function renderPanel(){
 if(mix.active)return;
 const t=known.get(selected),el=$('aside',room);
 if(!el)return;
 el.classList.toggle('version-panel',!!t&&!t.blocked&&!openFiles);
 if(openFiles){filePanel(el);return}
 const header=(title,extra)=>'<div class="row panelHead">'+small('list','left','К списку','panelBack')+'<h2>'+title+'</h2>'+extra+'</div>';
 if(!t){
  el.innerHTML=header('Версии трека',small('exit','close','Закрыть','push'))+'<p class="message">Выбери трек из списка.</p>';
  return
 }
 if(t.blocked){
  el.innerHTML=header('Только Spotify',small('exit','close','Закрыть','push'))+'<b>'+text(t.artist)+' — '+text(t.title)+'</b><div class="message">Автоматические замены и предупреждения выключены для этой записи.</div>'+btn('allow','Разрешить замены','pill');
  return
 }
 if(variant>=t.variants.length)variant=preferredPanelVariant(t);
 const v=selectedVariant(),ref=v?.kind==='reference',chosen=!!v&&(t.chosen===v.id||t.approved===v.id);
 const entries=panelVersions(t),idx=t.record;
 const searching=state.active===t.uri||t.retry;
 const playable=panelTransport(t).playable;
 const saved=chosen?'<span class="version-saved">'+icon('tick',16)+'Выбрано</span>':
  playableVariant(v)?btn('confirm','Выбрать','pill'):
  ref&&v.full?btn('approve','Подходит · скачать','pill','Скачать полный файл и выбрать его'):'';
 const statusLine=t.error?text(t.error):t.stale?'Выбранная запись изменилась. Сравни версии ещё раз.':
  ref?(v.full?(t.approved===v.id?'Полный файл скачан и выбран для этого трека.':'Доступен полный файл: «Подходит · скачать» загрузит и выберет его. Короткие превью не скачиваются и статус не меняют.'):
   'У источника нет публичного полного файла: доступны только карточка и превью. Короткие превью не скачиваются и не заменяют трек.'):
  variant===-1&&!t.playable?'Недоступно в Spotify':
  v&&!playable?(v.kind==='fcensor'&&!v.stored?'Файл ещё не сохранён. Выбери версию, чтобы загрузить его.':'Аудиофайл пока недоступен'):
  !t.variants.length&&!searching?'Подходящих версий пока нет':'';
 const linkActions=ref?'<div class="row version-links">'+btn('openLink','Открыть в браузере','pill')+
  btn('copy',icon('copy',15),'pill','Копировать ссылку')+(t.bookmark===v.id?'':btn('remember',icon('plus',15),'pill','Сохранить ссылку'))+'</div>':'';
 let bookmarked=false;
 try{bookmarked=new URL(t.bookmark).protocol==='https:'&&t.bookmark!==v?.id}catch{}
 const savedLink=bookmarked?'<div class="row version-links">'+
  btn('openBookmark',icon('link',15)+'Сохранённая ссылка','pill','Открыть сохранённую ссылку: '+t.bookmark)+'</div>':'';
 const searchState=Object.entries(t.providers||{}).map(([name,result])=>
  '<div>'+text(name)+' · '+(result.error?text(result.error):result.count)+'</div>').join('');
 const details=idx?'<div>F_ckCensor · '+catalogName(idx.catalog)+' · № '+text(idx.id)+' · '+text(catalogVersion(idx))+'</div>'+
  (idx.change?'<div>Запись изменена без смены номера.</div>':''):'';
 const difference=v?.review&&Math.abs(t.ms-v.ms)>4500?'<div class="message version-note amber">Разница в длительности · '+stamp(Math.abs(t.ms-v.ms))+'</div>':'';
 const action=(a,g,label,tail='')=>btn(a,icon(g,18)+'<span class="cut">'+label+'</span>'+tail+icon('right',16),'version-action');
 let menuBody='';
 if(panelMenu==='versions'){
  menuBody=entries.map(entry=>{
   const active=entry.index===variant,picked=entry.v&&(t.chosen===entry.v.id||t.approved===entry.v.id);
   return btn('version:'+entry.index,panelBadge(entry)+'<span class="grow cut">'+text(entry.title)+'</span>'+
    '<span class="muted">'+(entry.ms?stamp(entry.ms):'')+'</span>'+(picked?'<span class="green">'+icon('check',16)+'</span>':''),
    'version-choice'+(active?' active':''),entry.title)
  }).join('')
 }else if(panelMenu==='actions'){
 menuBody=(v?btn(chosen?'reset':'reject',chosen?'Отменить выбор':'Не подходит','version-choice'):'')+
   (t.reason!=='Другая запись'?btn('wrongSelected','Другая запись','version-choice'):'')+
   btn('markSelected',t.marked&&t.reason!=='Другая запись'?'Обновить отметку':'Отметить цензуру','version-choice')+
   (!t.marked&&t.record?btn('dismissSelected','Здесь всё нормально','version-choice'):'')+
   (t.marked?btn('clear','Снять отметку','version-choice'):'')+btn('block','Только Spotify','version-choice')+
   (t.rejected?btn('restore','Вернуть отклонённые','version-choice'):'')+
   (bookmarked?btn('openBookmark','Открыть сохранённую ссылку','version-choice'):'')+
   ((details||searchState||difference)?btn('panelDetails','Источники и сведения','version-choice'):'')
 }else if(panelMenu==='details'){
  menuBody='<div class="version-details">'+details+difference+searchState+'</div>'
 }
 const menuTitle={versions:'Все версии',actions:'Действия',details:'Источники и сведения'}[panelMenu];
 const popover=menuTitle?'<div class="version-overlay"><div class="version-popup" role="region" aria-label="'+menuTitle+'">'+
  '<div class="row version-popup-head"><b class="grow">'+menuTitle+'</b>'+small('panelDismiss','close','Закрыть меню')+'</div>'+
  '<div class="version-popup-body">'+menuBody+'</div></div></div>':'';
 el.innerHTML=header('Версии трека',small('panelActions','more','Действия'))+
  '<div class="version-cover">'+art(t)+'</div>'+
  '<div class="row version-track"><div class="grow"><h3 class="cut" title="'+text(t.title)+'">'+text(t.title)+'</h3><span class="cut muted">'+text(t.artist)+'</span></div>'+
  (approving.has(t.uri)?'<span class="muted">Загрузка…</span>':saved)+'</div>'+
  panelTabs(entries)+
  '<div class="version-progress"><div class="version-wave"><div class="version-bars" aria-hidden="true">'+
   Array.from({length:56},(_,i)=>'<i style="height:'+(20+Math.round(Math.abs(Math.sin(i*2.7)*Math.sin(i*.61+1))*70))+'%"></i>').join('')+'</div>'+
   '<input class="version-seek" type="range" min="0" step="100" aria-label="Позиция в записи"></div>'+
   '<div class="row times"><time class="version-elapsed"></time><time class="version-length"></time></div></div>'+
  '<div class="row version-transport">'+btn('panelBack10',icon('back10',25),'small','Назад на 10 секунд')+
   btn('panelPlay',icon('play',27,true),'version-play','Воспроизвести')+btn('panelNext10',icon('next10',25),'small','Вперёд на 10 секунд')+'</div>'+
  (statusLine?'<div class="message version-note">'+statusLine+'</div>':'')+difference+linkActions+savedLink+
  '<div class="version-actions">'+action('panelVersions','versions','Все версии','<b>'+entries.length+'</b>')+
   action('file','file','Добавить свой файл')+(searching?'<div class="version-searching">'+icon('search',18)+'Поиск идёт…</div>':action('retry','search','Найти ещё'))+'</div>'+popover;
 $('.version-seek',el).oninput=event=>seekPanel(t,Number(event.target.value));
 refreshPanelTransport();
 syncMixControls()
}

/* ---------- Playback of the chosen or automatic database replacement ---------- */
// The muted-Spotify state/seek bridge is adapted from Tether00/spicetify-my-version (MIT):
// https://github.com/Tether00/spicetify-my-version
const playableVariant=v=>!!v&&(v.kind==='local'||v.kind==='fcensor');
const variantById=(t,id)=>t?.variants?.find(v=>v.id===id);
function replacementChoice(uri){
 const t=known.get(uri);if(!t)return null;
 const v=variantById(t,t.chosen);
 if(t.blocked)return null;
 if(playableVariant(v))return v;
 const auto=t.auto?variantById(t,t.auto):null;
 return playableVariant(auto)?auto:null;
}
let audioContext=null;
function getAudioContext(){
 if(!audioContext)audioContext=new (window.AudioContext||window.webkitAudioContext)();
 return audioContext;
}
const engine={ready:false,api:null,pb:null,events:null,real:null,shown:{pos:0,at:0},nativeSeekAt:0,hold:false,
 userVol:null,load:0,uri:null,key:'',failedKey:'',failedAt:0,bypass:false,volumeHooks:false,
 nativeSetVolume:null,nativeRaise:null,nativeLower:null,nativeSeekTo:null,nativeSeekBy:null,nativePrev:null,
 nativeGetState:null,nativePause:null,nativeResume:null,nativePlay:null,nativeSkipNext:null};
let previewTimer=null,clipSource=null,clipGain=null,pendingSeek=0;
// Недоступный трек не может играть в нативном Spotify. Движок подставляет его
// состояние в PlayerAPI, поэтому им управляет основной плеер, а звук даёт Web Audio.
const virtual={active:false,uri:'',track:null,item:null,base:null,queue:[],index:-1,paused:false,ended:false,positionMs:0,nativeUri:''};
let prefetch=null,prefetchBusy='';
const clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,Number(v)||0));
// Spotify Desktop применяет кубическую кривую к положению ползунка громкости.
const volumeGain=v=>Math.pow(clamp(v),3);
const nativePos=s=>s?Number(s.positionAsOfTimestamp||0)+(s.isPaused?0:Date.now()-Number(s.timestamp||0)):0;
const isLocalOutput=()=>S?.Platform?.ConnectAPI?.state?.activeDevice?.isLocal!==false;
function saveVolume(vol,held){
 try{localStorage.setItem('rplPlaybackVolume',JSON.stringify({vol,held}))}catch{}
}
function savedVolume(){
 try{return JSON.parse(localStorage.getItem('rplPlaybackVolume')||'null')}catch{return null}
}
function bufferPlayer(buffer,level){
 const ctx=getAudioContext(),gain=ctx.createGain();gain.gain.value=level;gain.connect(ctx.destination);
 let src=null,env=null,offset=0,startedAt=0;
 const p={duration:buffer.duration,ended:false,onended:null,
  get paused(){return !src},
  get currentTime(){return src?Math.max(offset,ctx.currentTime-startedAt):offset},
  get level(){return gain.gain.value},
  set currentTime(t){const was=!!src;p.pause();offset=Math.min(Math.max(0,Number(t)||0),buffer.duration);p.ended=false;if(was)p.play(.06)},
  set volume(v){gain.gain.setTargetAtTime(clamp(v),ctx.currentTime,.015)},
  play(delay=0){
   if(src)return;ctx.resume().catch(()=>{});
   const s=src=ctx.createBufferSource(),e=env=ctx.createGain();
   s.buffer=buffer;s.connect(e).connect(gain);
   s.onended=()=>{e.disconnect();if(src!==s)return;src=null;offset=buffer.duration;p.ended=true;p.onended?.()};
   const t=ctx.currentTime+delay;e.gain.setValueAtTime(0,t);e.gain.linearRampToValueAtTime(1,t+.12);
   startedAt=t-offset;s.start(t,offset);
  },
  pause(){
   if(!src)return;offset=p.currentTime;const t=ctx.currentTime;
   env.gain.cancelScheduledValues(t);env.gain.setValueAtTime(env.gain.value,t);env.gain.linearRampToValueAtTime(0,t+.06);
   src.stop(t+.06);src=env=null;
  },
  close(){p.pause();setTimeout(()=>gain.disconnect(),600)}
 };
 return p;
}
function showEngineVolume(){
 const pb=engine.pb;if(!pb)return;
 try{pb._muteHelper?.onVolumeChange?.(pb._volume);pb.emitVolume?.()}catch{}
}
function setEngineVolume(v){
 engine.userVol=clamp(v);
 if(audio)audio.volume=volumeGain(engine.userVol);
 if(engine.userVol>0.001)saveVolume(engine.userVol,true);
 showEngineVolume();
}
function holdEngineVolume(){
 if(engine.userVol!==null||!engine.pb)return;
 if(engine.volumeHooks){
  engine.userVol=clamp(engine.pb.__volume);
  engine.pb.__volume=0;engine.nativeSetVolume?.(0);showEngineVolume();
 }else{
  engine.userVol=clamp(engine.pb.__volume);engine.nativeSetVolume?.(0);
 }
}
function releaseEngineVolume(){
 if(engine.userVol===null)return;
 if(!engine.pb)return;
 const v=engine.userVol;engine.userVol=null;saveVolume(v,false);
 if(engine.volumeHooks)engine.pb.__volume=v;
 engine.nativeSetVolume?.(v);showEngineVolume();
}
function refreshEngineState(){
 if(engine.events&&engine.real){
  try{engine.events.emit('update',engine.real)}catch{}
 }
}
function rewriteState(s){
 if(!s?.item?.uri)return s;
 if(engine.userVol===null)return s;
 const uri=s.item.uri,mine=audio&&uri===engine.uri;
 const v=replacementChoice(uri);
 if(!v)return s;
 const duration=mine?audio.duration:(Number(v.ms||tDuration(uri))||0)/1000;
 if(!duration)return s;
 const pos=mine?audio.currentTime:Math.min(nativePos(s)/1000,duration);
 engine.shown={pos,at:Date.now()};
 return {...s,duration:duration*1000,positionAsOfTimestamp:pos*1000,timestamp:engine.shown.at,
  item:{...s.item,duration:{milliseconds:duration*1000}}};
}
function tDuration(uri){
 const t=known.get(uri);return t?.ms||0;
}
function virtualItem(t,base){
 const bi=base?.item||{},img=t.img||'';
 const artists=String(t.artist||'').split(',').map(s=>s.trim()).filter(Boolean);
 return {...bi,uri:t.uri,name:t.title,type:'track',
  duration:{milliseconds:Math.max(1,Number(t.ms)||1)},isExplicit:false,isPlayable:true,
  artists:artists.map(name=>({type:'artist',uri:'',name})),
  album:{...(bi.album||{}),uri:'',name:t.album||'',images:img?[{url:img,label:'standard'}]:[]},
  metadata:{...(bi.metadata||{}),title:t.title,artist_name:t.artist||'',album_title:t.album||'',
   duration:String(Math.max(1,Number(t.ms)||1)),requested_uri:t.uri,artist_uri:'',album_uri:'',album_artist:'',
   album_artist_name:t.artist||'',image_url:img,image_large_url:img,image_small_url:img,image_xlarge_url:img,
   has_lyrics:'false',media_type:'audio','media.type':'audio',provider:'context',track_player:'audio'}};
}
function virtualDurationMs(){
 const t=virtual.track||{},v=replacementChoice(t.uri)||variantById(t,t.chosen);
 return Math.max(1,Number(audio&&engine.uri===virtual.uri?audio.duration*1000:0)||Number(v?.ms||t.record?.ms||t.ms)||0);
}
function virtualPositionMs(){
 const d=virtualDurationMs();
 if(audio&&engine.uri===virtual.uri)return Math.max(0,Math.min(d,audio.currentTime*1000));
 return Math.max(0,Math.min(d,virtual.positionMs||0));
}
function virtualState(){
 const d=virtualDurationMs(),pos=virtualPositionMs();
 const item={...(virtual.item||{}),duration:{milliseconds:d},
  metadata:{...(virtual.item?.metadata||{}),duration:String(Math.round(d))}};
 const restrictions={...(virtual.base?.restrictions||{}),
  canPause:!virtual.paused,canResume:!!virtual.paused,
  disallowPausingReasons:virtual.paused?['already_paused']:[],
  disallowResumingReasons:virtual.paused?[]:['already_playing']};
 return {...(virtual.base||{}),timestamp:Date.now(),positionAsOfTimestamp:pos,duration:d,
  isPaused:!!virtual.paused,isBuffering:false,restrictions,item};
}
function virtualPause(){
 if(!virtual.active)return;
 virtual.positionMs=virtualPositionMs();virtual.paused=true;
 if(audio)audio.pause();
 refreshEngineState();update(true);
}
async function virtualResume(){
 if(!virtual.active)return;
 if(virtual.ended){virtual.ended=false;virtual.positionMs=0;engine.hold=false;if(audio)engineSeek(0)}
 virtual.paused=false;
 await getAudioContext().resume().catch(()=>{});
 if(audio){engine.hold=false;audio.play()}
 refreshEngineState();engineTick();update(true);
}
function virtualSeek(ms){
 if(!virtual.active)return;
 const d=virtualDurationMs(),pos=Math.max(0,Math.min(d,Number(ms)||0));
 virtual.ended=false;
 if(audio&&engine.uri===virtual.uri){
  engine.hold=false;audio.currentTime=pos/1000;if(!virtual.paused)audio.play();
 }else virtual.positionMs=pos;
 refreshEngineState();
}
function finishVirtual(){
 if(!virtual.active)return false;
 virtual.positionMs=virtualDurationMs();virtual.paused=true;virtual.ended=true;engine.hold=true;
 if(audio)audio.pause();
 refreshEngineState();update(true);return true;
}
function leaveVirtualSession(silent=false){
 if(!virtual.active)return;
 virtual.active=false;virtual.paused=true;virtual.ended=false;virtual.positionMs=0;virtual.uri='';virtual.track=null;virtual.item=null;
 virtual.queue=[];virtual.index=-1;
 document.body.classList.remove('rpl-virtual-active');
 engine.load++;engine.uri=null;engine.key='';engine.hold=false;
 if(audio){audio.close();audio=null}
 releaseEngineVolume();
 const st=engine.nativeGetState?.()||null;
 if(st){engine.real=st;if(!silent&&engine.events)try{engine.events.emit('update',st)}catch{}}
}
function collectVirtualQueue(uri){
 const seen=new Set(),out=[];
 for(const row of $$('.Root__main-view '+ROW_SELECTOR)){
  const title=row.querySelector('.main-trackList-rowMainContentTitle');if(!title)continue;
  const u=rowUri(row,title);if(u&&!seen.has(u)){seen.add(u);out.push(u)}
 }
 if(uri&&!seen.has(uri))return [uri];
 return out;
}
async function startVirtual(t,opts={}){
 if(!t?.uri||!replacementChoice(t.uri))return false;
 if(!engine.ready){warn('Плеер Spotify ещё запускается. Повтори через секунду.');return false}
 stopMix();
 if(virtual.active&&virtual.uri===t.uri){
  if(virtual.paused||virtual.ended)await virtualResume();else refreshEngineState();
  return true
 }
 stopPreview(true);
 const underlying=engine.nativeGetState?.()||null;
 const queue=Array.isArray(opts.queue)&&opts.queue.length?opts.queue.slice():collectVirtualQueue(t.uri);
 if(!queue.includes(t.uri))queue.push(t.uri);
 // Сначала даём Spotify штатно показать паузу и снять свой индикатор текущей строки,
 // затем подменяем состояние на виртуальный трек.
 if(underlying?.isPaused===false){
  engine.nativePause?.();
  for(let i=0;i<15;i++){
   await sleep(40);
   const paused=engine.nativeGetState?.()?.isPaused;
   const indicator=$('.Root__main-view .main-trackList-rowMarker img[src*="equaliser"]');
   if(paused&&!indicator)break
  }
 }
 if(underlying?.item?.uri!==engine.nativeGetState?.()?.item?.uri)return false;
 virtual.restore=virtual.active?virtual.restore:underlying?.isPaused===false;
 virtual.active=true;virtual.uri=t.uri;virtual.track=t;virtual.base=underlying||virtual.base||{};
 virtual.nativeUri=underlying?.item?.uri||'';virtual.item=virtualItem(t,virtual.base);
 virtual.queue=queue;virtual.index=queue.indexOf(t.uri);virtual.paused=false;virtual.ended=false;virtual.positionMs=0;
 document.body.classList.add('rpl-virtual-active');
 engine.failedKey='';engine.failedAt=0;
 engine.load++;engine.uri=null;engine.key='';engine.hold=false;
 if(audio){audio.close();audio=null}
 prefetch=null;prefetchBusy='';
 releaseEngineVolume();
 engine.real=virtualState();
 refreshEngineState();engineTick();update(true);
 return true
}
async function playNativeFromVirtual(uri){
 leaveVirtualSession(true);
 try{await nativePlayUri(uri);return true}
 catch(e){warn('Не удалось включить следующий трек в Spotify.');diag('Переход из виртуального плеера '+e.name);return false}
}
async function advanceVirtual(dir){
 if(!virtual.active)return false;
 const step=dir<0?-1:1;
 if(step<0&&audio&&audio.currentTime>3){engineSeek(0);return true}
 for(let i=virtual.index+step;i>=0&&i<virtual.queue.length;i+=step){
  const uri=virtual.queue[i];if(uri===virtual.uri)continue;
  if(!valid(uri))continue;
  const t=known.get(uri);
  if(t?.playable===false){
   if(replacementChoice(uri)){await startVirtual(t,{queue:virtual.queue});return true}
   continue
  }
  return playNativeFromVirtual(uri)
 }
 if(step>0)return finishVirtual();
 engineSeek(0);return true
}
function nextTrackUri(){
 try{if(nativeState()?.repeat===2)return ''}catch{}
 const lists=[];
 try{lists.push(S?.Queue?.nextTracks)}catch{}
 try{lists.push(nativeState()?.nextItems)}catch{}
 for(const list of lists){
  if(!Array.isArray(list))continue;
  for(const entry of list){
   if(!entry||entry.provider==='ad')continue;
   const item=entry.contextTrack||entry;
   if(item?.metadata?.is_advertisement==='true')continue;
   const uri=item?.uri||entry.uri;
   if(valid(uri))return uri;
  }
 }
 return '';
}
function schedulePrefetch(){
 if(!engine.ready||engine.bypass)return;
 const next=nextTrackUri();
 if(!next||next===engine.uri){prefetch=null;return}
 const v=replacementChoice(next);
 if(!v){prefetch=null;return}
 if(prefetch?.key===v.key||prefetchBusy===v.key)return;
 prefetch=null;prefetchBusy=v.key;
 request('audio',{uri:next,id:v.id,clip:false,start:0},true).then(raw=>{
  if(prefetchBusy!==v.key)return;
  if(nextTrackUri()===next&&engine.uri!==next)prefetch={key:v.key,uri:next,raw};
 }).catch(()=>{}).finally(()=>{if(prefetchBusy===v.key)prefetchBusy=''});
}
function attachEngineAudio(buffer,at,variant){
 audio?.close();engine.hold=false;
 const a=audio=bufferPlayer(buffer,volumeGain(engine.userVol??1));
 a.currentTime=at;
 a.onended=()=>{
  if(audio!==a)return;
  if(engine.real?.repeat===2)return engineSeek(0);
  engine.hold=true;
  try{if(engine.api?.skipToNext)engine.api.skipToNext();else P.next()}catch{}
 };
 refreshEngineState();
}
function engineSeek(t){
 if(virtual.active){virtualSeek(t*1000);return}
 if(!audio)return;engine.hold=false;audio.currentTime=t;refreshEngineState();
 const dur=Number(engine.real?.duration||0);
 if(engine.nativeSeekTo&&dur&&t*1000<dur-5000){engine.nativeSeekAt=Date.now();engine.nativeSeekTo(t*1000)}
}
function reportPlayback(uri,v,error=''){
 const t=known.get(uri),chosen=t?.chosen?variantById(t,t.chosen):null;
 if(!playableVariant(chosen)||chosen.key!==v.key)return;
 if(!error&&t.status==='done')return;
 request('playback',{uri,key:v.key,error}).then(sync).catch(()=>{})
}
function explainAudio(e){
 if(e.name==='TimeoutError')return 'Истекло время ожидания'
 if(e.name==='EncodingError'||e.name==='NotSupportedError')return 'Не удалось декодировать запись'
 if(e.name==='TypeError')return 'Нет связи с модулем замен'
 return String(e.message||'Запись недоступна').slice(0,120)
}
async function startEngineAudio(uri,variant){
 const token=++engine.load;
 try{
  let raw;
  if(!virtual.active&&prefetch&&prefetch.uri===uri&&prefetch.key===variant.key){raw=prefetch.raw;prefetch=null}
  else raw=await request('audio',{uri,id:variant.id,clip:false,start:0},true);
  if(token!==engine.load||engine.uri!==uri||replacementChoice(uri)?.key!==variant.key)return;
  const buffer=await getAudioContext().decodeAudioData(raw.slice(0));
  if(token!==engine.load||engine.uri!==uri||replacementChoice(uri)?.key!==variant.key)return;
  const state=nativeState()||engine.real;
  const pos=virtual.active?0:Math.max(0,Math.min(buffer.duration,nativePos(state)/1000));
  holdEngineVolume();
  attachEngineAudio(buffer,pos>=2?pos:0,variant);
  if(!nativePaused())audio.play();
  reportPlayback(uri,variant);
  refreshEngineState();
 }catch(e){
  if(token!==engine.load)return;
  audio?.close();audio=null;engine.hold=false;engine.failedKey=variant.key;engine.failedAt=Date.now();
  releaseEngineVolume();refreshEngineState();
  const reason=explainAudio(e);
  reportPlayback(uri,variant,reason);
  if(virtual.active&&virtual.uri===uri){
   const resume=virtual.restore,previous=virtual.nativeUri;
   leaveVirtualSession();
   if(resume&&previous&&nativePaused()&&nativeState()?.item?.uri===previous)nativeResume()
  }
  warn('Не удалось включить замену. '+reason);
  diag('Замена не загружена '+variant.kind+' '+reason);
 }
}
async function initEngine(){
 for(let i=0;i<160;i++){
  if(S?.Platform?.PlayerAPI&&S.Platform.PlaybackAPI&&(S.Platform.PlaybackAPI.__volume>=0||i>45))break;
  await sleep(100);
 }
 const api=S?.Platform?.PlayerAPI,pb=S?.Platform?.PlaybackAPI;
 if(!api||!pb)return;
 engine.api=api;engine.pb=pb;
 getAudioContext();
 engine.nativeSetVolume=pb.setVolume?.bind(pb);
 engine.nativeRaise=pb.raiseVolume?.bind(pb);
 engine.nativeLower=pb.lowerVolume?.bind(pb);
 engine.nativeSeekTo=api.seekTo?.bind(api);
 engine.nativeSeekBy=api.seekBy?.bind(api);
 engine.nativePrev=api.skipToPrevious?.bind(api);
 engine.nativeGetState=api.getState?.bind(api);
 engine.nativePause=api.pause?.bind(api);
 engine.nativeResume=api.resume?.bind(api);
 engine.nativePlay=api.play?.bind(api);
 engine.nativeSkipNext=api.skipToNext?.bind(api);
 try{
  Object.defineProperty(pb,'_volume',{configurable:true,
   get(){return engine.userVol!==null&&isLocalOutput()?engine.userVol:this.__volume},
   set(v){this.__volume=v;try{this._muteHelper?.onVolumeChange?.(this._volume)}catch{};if(engine.userVol===null&&isLocalOutput()&&v>=0)saveVolume(v,false)}
  });
  engine.volumeHooks=true;
 }catch{engine.volumeHooks=false}
 if(engine.volumeHooks&&engine.nativeSetVolume){
  pb.setVolume=async v=>(engine.userVol!==null&&isLocalOutput()?setEngineVolume(v):engine.nativeSetVolume(v));
  if(engine.nativeRaise)pb.raiseVolume=async()=>engine.userVol!==null&&isLocalOutput()?setEngineVolume(engine.userVol+.0625):engine.nativeRaise();
  if(engine.nativeLower)pb.lowerVolume=async()=>engine.userVol!==null&&isLocalOutput()?setEngineVolume(engine.userVol-.0625):engine.nativeLower();
 }
 const saved=savedVolume();
 if(saved?.held){engine.userVol=clamp(saved.vol);showEngineVolume()}
 else if(saved&&engine.nativeSetVolume&&Math.abs(Number(saved.vol)-Number(pb.__volume))>.005)engine.nativeSetVolume(saved.vol);
 try{engine.real=api.getState?.()||null}catch{engine.real=null}
 try{
  const events=api.getEvents?.();
  if(events&&typeof events.emit==='function'){
   engine.events=events;const emit=events.emit.bind(events);
   events.emit=(type,data)=>{
    if(type==='update'&&data?.item){
     if(virtual.active){
      const switched=data.item.uri!==virtual.nativeUri&&data.item.uri!==virtual.uri;
      if(!switched){engine.real=virtualState();return emit(type,rewriteState(engine.real))}
      leaveVirtualSession(true);
     }
     if(data!==engine.real){
      const restarted=audio&&data.item.uri===engine.real?.item?.uri&&data.positionAsOfTimestamp<1500&&nativePos(engine.real)>3000&&Date.now()-engine.nativeSeekAt>2000;
      if(restarted){engine.hold=false;audio.currentTime=0}
      engine.real=data;
     }
     data=rewriteState(data);
    }
    return emit(type,data);
   };
  }
 }catch{}
 if(engine.nativeGetState)api.getState=()=>virtual.active?virtualState():engine.nativeGetState();
 if(engine.nativePause)api.pause=async(...args)=>virtual.active?virtualPause():engine.nativePause(...args);
 if(engine.nativeResume)api.resume=async(...args)=>virtual.active?virtualResume():engine.nativeResume(...args);
 if(engine.nativePlay)api.play=async(...args)=>{
  stopMix();
  if(virtual.active)leaveVirtualSession();
  return engine.nativePlay(...args);
 };
 if(engine.nativeSkipNext)api.skipToNext=async(...args)=>virtual.active?advanceVirtual(1):engine.nativeSkipNext(...args);
 if(engine.nativeSeekTo)api.seekTo=async ms=>{
  if(virtual.active){virtualSeek(ms);return}
  return audio?engineSeek(ms/1000):engine.nativeSeekTo(ms)
 };
 if(engine.nativeSeekBy)api.seekBy=async ms=>{
  if(virtual.active){virtualSeek(virtualPositionMs()+Number(ms||0));return}
  return audio?engineSeek(audio.currentTime+ms/1000):engine.nativeSeekBy(ms)
 };
 if(engine.nativePrev)api.skipToPrevious=async(...args)=>{
  if(virtual.active){
   if(audio&&audio.currentTime>3)return engineSeek(0);
   return advanceVirtual(-1)
  }
  if(!audio)return engine.nativePrev(...args);
  if(audio.currentTime>3)return engineSeek(0);
  engine.nativeSeekAt=Date.now();if(engine.nativeSeekTo)await engine.nativeSeekTo(0);
  return engine.nativePrev(...args);
 };
 engine.ready=true;
 setInterval(engineTick,250);
}
function enterOriginalPreview(){
 engine.bypass=true;engine.load++;
 if(audio){audio.close();audio=null}
 engine.uri=null;engine.key='';engine.hold=false;releaseEngineVolume();refreshEngineState();
}
function exitOriginalPreview(){
 engine.bypass=false;engine.uri=null;engine.key='';refreshEngineState();engineTick();
}
function engineTick(){
 if(!engine.ready||!engine.api)return;
 refreshPanelTransport();
 if(mix.session){
  const s=mix.session;
  if(!s.starting&&(!nativePaused()||nativeState()?.item?.uri!==s.origin||!isLocalOutput()))stopMix();
  else{mixProgress(s);return}
 }
 if(engine.bypass)return;
 let state=engine.real;try{const fresh=engine.api.getState?.();if(fresh)state=fresh}catch{}
 if(!state?.item)return;
 if(state!==engine.real)engine.real=state;
 if(!isLocalOutput()){if(audio&&!audio.paused)audio.pause();return}
 const uri=state.item.uri||null,v=uri?replacementChoice(uri):null,key=v?v.key:'';
 if(virtual.active&&!v){leaveVirtualSession();return}
 const retry=!!v&&!audio&&v.key===engine.failedKey&&!state.isPaused&&Date.now()-engine.failedAt>120000;
 if(uri!==engine.uri||key!==engine.key||retry){
  const same=uri===engine.uri;
  if(audio){
   if(!v&&same&&engine.real?.duration){engine.nativeSeekAt=Date.now();engine.nativeSeekTo?.(Math.min(audio.currentTime*1000,engine.real.duration))}
   audio.close();audio=null;
  }
  engine.load++;engine.uri=uri;engine.key=key;engine.hold=false;
  releaseEngineVolume();
  if(v)startEngineAudio(uri,v);
  refreshEngineState();
 }
 if(!audio)return;
 if(engine.volumeHooks&&engine.pb.__volume>0&&engine.userVol!==null){
  engine.userVol=clamp(engine.pb.__volume);engine.pb.__volume=0;engine.nativeSetVolume?.(0);audio.volume=volumeGain(engine.userVol);
 }
 if(state.isPaused)audio.pause();
 else if(!engine.hold){
  if(audio.paused&&!audio.ended)audio.play();
  const dur=Number(state.duration||0);
  if(engine.nativeSeekTo&&dur&&nativePos(state)>dur-5000&&Date.now()-engine.nativeSeekAt>2000){
   engine.nativeSeekAt=Date.now();engine.nativeSeekTo(0);
  }
  if(Math.abs(engine.shown.pos+(Date.now()-engine.shown.at)/1000-audio.currentTime)>.3)refreshEngineState();
 }
 if(engine.userVol!==null&&!virtual.active)schedulePrefetch();
}

/* ---------- Preview fragments and panel player ---------- */
function stopClip(){
 if(clipSource){const s=clipSource;clipSource=null;try{s.stop()}catch{}}
 if(clipGain){try{clipGain.disconnect()}catch{}clipGain=null}
}
function stopPreview(pauseNative=true){
 serial++;
 if(previewTimer){clearTimeout(previewTimer);previewTimer=null}
 stopClip();
 const old=job;job=null;
 if(old?.kind==='original'){
  if(pauseNative&&old.started&&nativeState()?.item?.uri===old.uid)nativePause();
  enterOriginalPreviewExit(old);
 }
 if(room.isConnected)renderPanel();
}
function enterOriginalPreviewExit(old){
 if(old?.bypass)exitOriginalPreview();
}
async function togglePreview(t,id){
 if(!t)return;
 const v=t.variants?.[variant];
 if(id==='a'&&!t.playable)return;
 if(id==='b'&&!playableVariant(v))return;
 stopMix();
 if(job?.id===id&&job?.uid===t.uri&&(id==='a'||job.variant===v.id)){stopPreview(true);return}
 stopPreview(true);
 const span=bounds(t,id==='b'?(v.ms||t.ms):t.ms);
 if(id==='a')return startOriginalPreview(t,span);
 const my={id:'b',kind:'clip',uid:t.uri,variant:v.id,key:v.key,serial:++serial,
           originalUri:nativeState()?.item?.uri,resume:!nativePaused()};job=my;
 if(room.isConnected)renderPanel();
 try{
  if(my.resume)await engine.api.pause();
  if(job!==my)return;
  if(nativeState()?.item?.uri!==my.originalUri){stopPreview(false);return}
  const raw=await request('audio',{uri:t.uri,id:v.id,clip:true,start:span.start},true);
  if(job!==my)return;
  const ctx=getAudioContext();
  const buffer=await ctx.decodeAudioData(raw.slice(0));
  if(job!==my)return;
  await ctx.resume();
  if(job!==my)return;
  if(nativeState()?.item?.uri!==my.originalUri||!nativePaused()){stopPreview(false);return}
  const src=ctx.createBufferSource();clipGain=ctx.createGain();clipGain.gain.value=volumeGain(P?.getVolume?.()??1);
  src.buffer=buffer;src.connect(clipGain).connect(ctx.destination);
  clipSource=src;src.onended=()=>{if(clipSource===src)clipSource=null;if(job===my){job=null;if(room.isConnected)renderPanel()}};
  src.start();
 }catch(e){
  if(job!==my)return;
  stopPreview(false);
  if(my.resume&&my.originalUri&&nativeState()?.item?.uri===my.originalUri&&nativePaused())nativeResume();
  warn('Не удалось получить фрагмент. '+explainAudio(e));
  diag('Фрагмент замены '+e.name);
 }
}
async function startOriginalPreview(t,span,position=span?.start??0){
  const my={id:'a',kind:'original',uid:t.uri,serial:++serial,bypass:true,started:false,loading:true,position};job=my;
  enterOriginalPreview();if(room.isConnected)renderPanel();
  const ownsTrack=()=>job===my&&nativeState()?.item?.uri===t.uri;
  try{
   if(!ownsTrack()){
    const origin=nativeState()?.item?.uri;
    let failed;
    nativePlayUri(t.uri).catch(e=>{failed=e});
    for(let i=0;i<45&&job===my&&!ownsTrack();i++){
     const now=nativeState()?.item?.uri;
     if(failed)throw failed;
     if(now&&now!==origin)break;
     await sleep(100)
    }
   }
  if(job!==my)return;
  if(!ownsTrack())throw Error('Spotify не переключился на выбранную запись');
  my.started=true;
  if(engine.nativeSeekTo)await engine.nativeSeekTo(my.position);
  else await engine.api?.seekTo?.(my.position);
   if(!ownsTrack()){if(job===my)stopPreview(false);return}
   if(nativePaused())await engine.api.resume();
   if(!ownsTrack()){if(job===my)stopPreview(false);return}
   my.loading=false;
   refreshPanelTransport();
   if(span)previewTimer=setTimeout(()=>{if(job===my)stopPreview(true)},span.end-span.start);
  }catch(e){
   if(job!==my)return;
   stopPreview(false);
   warn('Не удалось включить запись Spotify. '+e.message);diag('Прослушивание Spotify '+e.name);
  }
}
async function playFullReplacement(t,v){
 if(!t||!playableVariant(v))return;
 stopMix();
 if(t.playable){
  try{
   if(current?.uri!==t.uri){await nativePlayUri(t.uri);for(let i=0;i<45&&nativeState()?.item?.uri!==t.uri;i++)await sleep(100)}
   else if(nativePaused())nativeResume();
  }catch(e){warn('Не удалось включить трек в Spotify.');diag('Запуск замены '+e.name)}
 }else{
  await startVirtual(t,{queue:collectVirtualQueue(t.uri)});
 }
}

/* ---------- UI actions ---------- */
function mountFlag(){
 const host=$('.main-nowPlayingBar-extraControls');
 if(flag?.element?.isConnected){
  if(host&&flag.element.parentElement!==host){host.prepend(flag.element);flag.element.classList.remove('float')}
  return;
 }
 const el=document.createElement('button');el.id='rpl-flag';el.type='button';el.dataset.rpl='flag';
 el.innerHTML='<span></span>';el.style.display='none';
 if(host)host.prepend(el);
 else{el.classList.add('float');document.body.append(el)}
 flag={element:el,label:'',icon:''};
}
function selectedRow(){return known.get(selected)}
function selectedVariant(){
 const t=selectedRow();return t?.variants?.[variant]||null;
}
function chosenVariant(t){
 return variantById(t,t?.chosen)||null;
}
function stopEverythingForAction(){
 if(job)stopPreview(true);
}
async function handleReplacementAction(action){
 if(!action)return;
 if(action.startsWith('mix:'))return mixAction(...action.split(':').slice(1));
 const getSelected=selectedRow,getVariant=selectedVariant,t=getSelected(),v=getVariant();
 if(action.startsWith('version:'))return switchPanelVersion(t,Number(action.slice(8)));
 const panelMenus={panelVersions:'versions',panelActions:'actions',panelDetails:'details',panelDismiss:''};
 if(Object.hasOwn(panelMenus,action)){
  panelMenu=panelMenus[action]===panelMenu?'':panelMenus[action];
  renderPanel();
  if(panelMenu)$('aside .version-popup-head button',room)?.focus({preventScroll:true});
  return
 }
 if(action==='panelPlay'&&t)return togglePanelPlayback(t);
 if((action==='panelBack10'||action==='panelNext10')&&t){
  if(panelTransport(t).playable)seekPanel(t,panelTransport(t).position+(action==='panelBack10'?-10000:10000));
  return
 }
 if(panelMenu){panelMenu='';$('.version-overlay',room)?.remove()}
 if(action==='listen')return playReplacements();
 if(action.startsWith('listen:'))return playReplacements(action.slice(7));
 if(action==='listenFull'&&t)return playReplacements(t.uri,listenPanelVariant(t));
 if(action==='open'){openRoom('');return}
 if(action==='flag'){await flagTrack(fromPlayer()?.uri);return}
 if(action==='file'){stopPreview(true);await chooseFile(t?.uri);return}
 if(action==='cancelFile'){openFiles=null;renderPanel();return}
 if(action.startsWith('bind:')&&openFiles){
  const picker=openFiles,track=picker.track;
  if(await mutate('bind',track,{id:action.slice(5)})){
   if(openFiles===picker){
    openFiles=null;variant=0;
    if(!rowsFor().some(t=>t.uri===track.uri)){selected='';detail=false}
    showRoom(true)
   }
   info('Свой файл привязан к треку')
  }
  return
 }
 if(action==='block'||action==='allow'){
  if(t){stopPreview(true);await setBlocked(t.uri,action==='block')}
  return
 }
 if(action==='restore'){if(t)await mutate('restore',t);return}
 if(action==='exit'){stopPreview(true);closeRoom();return}
 if(action==='refresh'){
  try{
   const result=await request('refresh');
   if(result.busy){info('Проверка уже идёт');return}
   if(result.wait){info('Повторная проверка через '+result.wait+' с');return}
   if(!result.accepted)throw Error();
   requestedRefresh=result.completed;
   info('Проверяю базу и хранилища…');
   if(state.completed>requestedRefresh)sync(state);
   else status()
  }catch{warn('Не удалось запустить проверку. Нет связи со службой замен.')}
  return
 }
 if(action==='search'){
  const input=$('input',room);if(!input)return;input.hidden=false;input.focus();return;
 }
 if(action.startsWith('tab:')){
  stopPreview(true);openFiles=null;tab=action.slice(4);selected='';variant=0;detail=false;filter='';showRoom(true);return;
 }
 if(action.startsWith('pick:')){
  stopPreview(true);openFiles=null;selected=action.slice(5);variant=preferredPanelVariant(selectedRow());detail=true;showRoom(true);return;
 }
 if(action==='list'){stopPreview(true);detail=false;showRoom(true);return}
 if(action==='prior'||action==='next'){
  if(!t||!t.variants.length)return;
  stopPreview(true);
  variant=(variant+(action==='next'?1:-1)+t.variants.length)%t.variants.length;
  renderPanel();return;
 }
if(action==='preview:a'){if(t)await togglePreview(t,'a');return}
if(action==='preview:b'){if(t)await togglePreview(t,'b');return}
if(action==='openLink'||action==='openBookmark'){
 const url=action==='openBookmark'?t?.bookmark:v?.id;
 if(url&&!openExternal(url))warn('Не удалось открыть ссылку в браузере. Скопируй её вручную.');
 return;
}
if(action==='copy'){
 if(!v)return;
 try{await navigator.clipboard.writeText(v.id);info('Ссылка скопирована')}
 catch{warn('Не удалось скопировать ссылку')}
 return;
}
if(action==='approve'){
 if(!t||!v)return;
 stopPreview(true);
 await approveReference(t,v);
 return;
}
if(action==='confirm'){
  if(!t||!v)return;stopPreview(true);
  if(await mutate('select',t,{id:v.id})){
   if(selected===t.uri)variant=preferredPanelVariant(selectedRow());
   info('Версия выбрана');if(room.isConnected)renderPanel()
  }
  return;
 }
 if(action==='reject'){
  if(!t||!v)return;stopPreview(true);await mutate('reject',t,{id:v.id});return;
 }
 if(action==='remember'){
  if(!t||!v)return;const ok=await mutate('remember',t,{id:v.id});
  if(ok)info('Ссылка сохранена');return;
 }
 if(action==='reset'){if(!t)return;stopPreview(true);await mutate('reset',t,{});return}
 if(action==='retry'){
  if(!t)return;
  if(t.retry||state.active===t.uri){info('Поиск уже идёт');return}
  if(await mutate('retry',t))info('Повторный поиск поставлен в очередь');return;
 }
 if(action==='clear'||action==='unmark'){
  stopPreview(true);const row=action==='unmark'?current:t;
  if(row)await mutate('clear',row,{});return;
 }
 if(action==='dismiss'||action==='dismissSelected'){
  stopPreview(true);const row=action==='dismiss'?current:t;if(row)await mutate('dismiss',row,{});return;
 }
 if(action==='mark'){
  const uri=fromPlayer()?.uri;
  if(uri&&await mark(uri))openRoom(uri);
  return;
 }
 if(action==='markSelected'||action==='wrongSelected'){
  if(!t)return;stopPreview(true);
  await mark(t.uri,action==='wrongSelected',true);
  return;
 }
 if(action==='goto'){
  getAudioContext().resume().catch(()=>{});
  openRoom(current?.uri||selected||'');return;
 }
 if(action==='full'){
  if(!t)return;
  stopPreview(true);
  await playFullReplacement(t,playableVariant(v)?v:chosenVariant(t));return;
 }
}
function handleUiClick(event){
 const el=event.target?.closest?.('[data-rpl]');
 if(!el)return;
 event.preventDefault();event.stopPropagation();
 getAudioContext().resume().catch(()=>{});
 handleReplacementAction(el.dataset.rpl).catch(e=>{
  diag('Ошибка действия '+e.name);warn('Не удалось выполнить действие. Проверь запуск SpotifyModRepair.');
 });
}

/* ---------- Direct clicks on unavailable replaced rows ---------- */
const ROW_SELECTOR='[data-testid="tracklist-row"], .main-trackList-trackListRow, [role="row"][aria-rowindex]';
function digTrackUri(value,depth=0,seen=null,budget=null){
 if(!value||depth>9)return null;
 if(typeof value==='string')return /^spotify:track:[A-Za-z0-9]{22}$/.test(value)?value:null;
 if(typeof value!=='object'||value.nodeType||value.window===value)return null;
 if(!seen)seen=new Set();if(seen.has(value))return null;seen.add(value);
 if(!budget)budget={n:1500};if(budget.n--<=0)return null;
 const keys=Object.keys(value);
 for(let i=0;i<keys.length;i++){
  const v=value[keys[i]];
  if(typeof v==='string'){if(v.startsWith('spotify:track:')&&/^spotify:track:[A-Za-z0-9]{22}$/.test(v))return v}
  else if(v&&typeof v==='object'){const found=digTrackUri(v,depth+1,seen,budget);if(found)return found}
 }
 return null;
}
function reactTrackUri(element,row){
 for(let node=element,depth=0;node&&depth<8;node=node.parentElement,depth++){
  const key=Object.keys(node).find(k=>k.startsWith('__reactProps$'));
  if(key){const found=digTrackUri(node[key]);if(found)return found}
  if(node===row)break;
 }
 return null;
}
function rowUri(row,target=null){
 for(const a of ['data-uri','data-track-uri']){
  const v=row.getAttribute(a);if(v&&/^spotify:track:[A-Za-z0-9]{22}$/.test(v))return v;
 }
 for(const link of row.querySelectorAll('a[href*="/track/"]')){
  const m=(link.getAttribute('href')||'').match(/\/track\/([A-Za-z0-9]{22})/);
  if(m)return 'spotify:track:'+m[1];
 }
 const n=row.querySelector("[data-uri^='spotify:track:'], [data-track-uri^='spotify:track:']");
 if(n){const v=n.getAttribute('data-uri')||n.getAttribute('data-track-uri');if(/^spotify:track:[A-Za-z0-9]{22}$/.test(v||''))return v}
 // В Spotify 1.3.14 строки не содержат ссылки на трек: ID лежит в React-пропсах.
 const fromReact=target?reactTrackUri(target,row):null;if(fromReact)return fromReact;
 // Резерв для строк без React-пропсов — сверяем подписи с медиатекой.
 const title=row.querySelector('.main-trackList-rowMainContentTitle')?.textContent?.trim();
 if(!title)return null;
 let artist=[...row.querySelectorAll('.main-trackList-rowMainContentSubTitle a[href^="/artist/"]')].map(a=>a.textContent.trim()).filter(Boolean).join(', ');
 if(!artist)artist=(row.querySelector('.main-trackList-rowMainContentSubTitle')?.textContent||'').replace(/^[EЕ]\s+/,'').replace(/\s+/g,' ').trim();
 const wantedTitle=normKey(title),wantedArtist=normKey(artist);
 const direct=knownByKey.get(wantedTitle+'\u0001'+wantedArtist);if(direct)return direct;
 for(const uri of knownByTitle.get(wantedTitle)||[]){
  const rowArtist=normKey(known.get(uri)?.artist);
  if(rowArtist===wantedArtist||(wantedArtist&&(rowArtist.includes(wantedArtist)||wantedArtist.includes(rowArtist))))return uri;
 }
 return null;
}
function directPlayTarget(event){
 const target=event.target;
 if(!target?.closest||target.closest('.rpl')||!target.closest(ROW_SELECTOR))return null;
 if(target.closest('a[href]'))return null;
 const control=target.closest('button,[role="button"]');
 if(control){
  const id=control.getAttribute('data-testid')||'',label=(control.getAttribute('aria-label')||'').toLowerCase();
  const play=id==='play-button'||control.classList.contains('main-trackList-rowImagePlayButton')||label.startsWith('play')||label.startsWith('pause')||label.startsWith('воспроиз');
  if(!play)return null;
 }
 const row=target.closest(ROW_SELECTOR),uri=row&&rowUri(row,target);
 if(!uri)return null;
 const t=known.get(uri);
 if(!t||t.playable)return null;
 const v=replacementChoice(uri);
 return playableVariant(v)?{t,v}:null;
}
let lastDirectPlay='',lastDirectAt=0;
function handleDirectPlay(event){
 const hit=directPlayTarget(event);if(!hit)return;
 event.preventDefault();event.stopPropagation();event.stopImmediatePropagation();
 const now=Date.now();if(lastDirectPlay===hit.t.uri&&now-lastDirectAt<1200)return;
 lastDirectPlay=hit.t.uri;lastDirectAt=now;
 getAudioContext().resume().catch(()=>{});
 if(virtual.active&&virtual.uri===hit.t.uri){
  if(virtual.paused||virtual.ended)virtualResume().catch(()=>{});else virtualPause();
  return;
 }
 startVirtual(hit.t,{queue:collectVirtualQueue(hit.t.uri)}).catch(()=>{});
}

/* ---------- Boot and background status ---------- */
let started=false;
async function startup(){
 if(started)return;started=true;
 for(let i=0;i<300;i++){if(window.Spicetify?.Player&&window.Spicetify?.Platform?.PlayerAPI)break;await sleep(100)}
 if(!window.Spicetify?.Player)return;
 S=window.Spicetify;
 getAudioContext();
 document.addEventListener('click',handleUiClick,true);
 document.addEventListener('click',handleDirectPlay,true);
 document.addEventListener('dblclick',handleDirectPlay,true);
 let decorateAt=0;
 document.addEventListener('pointerover',event=>{
  if(!event.target?.closest?.(ROW_SELECTOR))return;
  const now=Date.now();if(now-decorateAt<120)return;decorateAt=now;decorate();
 },true);
 document.addEventListener('keydown',event=>{
  if(mix.session&&event.code==='Space'&&!event.target?.closest?.('button,input,textarea,[contenteditable=true]')){
   event.preventDefault();event.stopImmediatePropagation();
   if(!event.repeat)toggleMix();
   return
  }
  if(event.key==='Escape'&&room.isConnected){
   if(mix.menu){closeMixMenu();return}
   if(panelMenu){panelMenu='';renderPanel();return}
   stopPreview(true);closeRoom()
  }
 },true);
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')stopPreview(true)});
 window.addEventListener('beforeunload',()=>{
  stopMix();
  stopPreview(true);
  if(virtual.active){virtual.active=false;document.body.classList.remove('rpl-virtual-active')}
  if(audio){audio.close();audio=null}
  if(engine.userVol!==null)releaseEngineVolume();
 });
 P.addEventListener?.('songchange',()=>{update(true);setTimeout(engineTick,10)});
 P.addEventListener?.('onplaypause',()=>{
  update(true);
  setTimeout(engineTick,10);
 });
 P.addEventListener?.('onprogress',()=>{if(engine.ready)engineTick()});
 P.addEventListener?.('onvolumechange',()=>{
  if(audio)audio.volume=volumeGain(engine.userVol??1);
 });
 initEngine().catch(()=>{});
 mountFlag();mountSide();update(true);status();
 registerMenu();
 setInterval(status,4000);
 setInterval(()=>{
  if(!S)return;
  mountSide();mountFlag();update(true);if(!menu)registerMenu();
  if(room.isConnected)position();
  },1200);
}

/* Read-only diagnostics for the local repair module and support scripts. */
try{
 Object.defineProperty(window,'__spotifyReplacementsDebug',{configurable:true,value:{
  snapshot(){
   const t=known.get(selected);
   return {
    ready:!!S,offline,rows:state.rows.length,version:state.version,probe:playerProbe,error:lastClientError,
    pdebug:{dynamic:true,pUri:nativeState()?.item?.uri||'',sUri:S?.Player?.data?.item?.uri||''},
    side:!!$('#rpl-side'),room:room.isConnected,card:card.isConnected,tab,selected,variant,detail,
    current:current?.uri||'',currentTitle:current?.title||'',
    chosen:state.rows.filter(x=>x.chosen).length,
    row:t?{uri:t.uri,title:t.title,status:t.status,chosen:t.chosen,auto:t.auto||'',stale:!!t.stale,mark:t.mark??null,
     variants:t.variants.map(v=>({kind:v.kind,id:v.id,source:v.source,ms:v.ms,key:v.key}))}:null,
    engine:{ready:engine.ready,uri:engine.uri,key:engine.key,bypass:engine.bypass,
     playing:!!audio&&!audio.paused,paused:audio?audio.paused:null,duration:audio?.duration||0,
     position:audio?.currentTime||0,userVol:engine.userVol,gain:audio?.level??0,nativeVol:engine.pb?.__volume??null,
     stateUri:engine.real?.item?.uri||'',stateDuration:engine.real?.duration||0},
    mix:mix.session?{id:mix.session.track.id,paused:mix.session.paused,loaded:!!mix.session.player,
     queue:mix.session.queue.length,index:mix.session.index,position:mix.session.player?.currentTime||0}:null,
    prefetch:prefetch?{uri:prefetch.uri,key:prefetch.key,bytes:prefetch.raw.byteLength}:null,prefetchBusy,
    virtual:{active:virtual.active,playing:!!audio&&!audio.paused,paused:virtual.paused,ended:virtual.ended,
     uri:virtual.uri,position:virtualPositionMs(),duration:virtualDurationMs(),queue:virtual.queue.length,index:virtual.index},
    job:job?{id:job.id,kind:job.kind,uid:job.uid,variant:job.variant||''}:null
   }
  }
 }});
}catch{}
startup();
})();
