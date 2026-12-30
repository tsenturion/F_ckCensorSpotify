(() => {
'use strict';
if (window.__spotifyReplacements) return;
window.__spotifyReplacements=true;
const endpoint='http://127.0.0.1:49838/__LOCAL_KEY__/';
const style=document.createElement('style'); style.textContent=__CSS__; document.head.append(style);
// Правую часть страницы Spotify может в любой момент переместить в свой слот.
const $=(s,node=document)=>node.querySelector(s)||(node===room&&dock.isConnected?dock.querySelector(s):null);
const $$=(s,node=document)=>node===room&&dock.isConnected?
 [...node.querySelectorAll(s),...dock.querySelectorAll(s)]:Array.from(node.querySelectorAll(s));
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
const dayLabel=n=>{try{return new Date(n*1000).toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'})}catch{return ''}};
const icons={flag:'M5 21V4c4-4 10 4 15 0v11c-5 4-11-4-15 0',close:'M5 5l14 14M19 5 5 19',left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',tick:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3 3 7-7',check:'M4 12l5 5L20 6',bars:'M4 9v6m4-10v14m4-16v18m4-14v10m4-8v6',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',search:'M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0',refresh:'M3 10a9 9 0 1 1 2 8M3 4v6h6',song:'M9 18V5l12-2v13M9 18a3.5 2.8 0 1 1-7 0 3.5 2.8 0 1 1 7 0M21 16a3.5 2.8 0 1 1-7 0 3.5 2.8 0 1 1 7 0',play:'M6 4l14 8-14 8Z',pause:'M6 5h4v14H6zM14 5h4v14h-4z',link:'M14 3h7v7m0-7L10 14M10 5H4v15h15v-6',copy:'M9 9h12v12H9zM5 15H3V3h12v2',download:'M12 3v12m-5-5 5 5 5-5M5 21h14'};
function icon(k,n=18,solid=false){return '<svg aria-hidden="true" width="'+n+'" height="'+n+'" viewBox="0 0 24 24" fill="'+(solid?'currentColor':'none')+'" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>'}
const btn=(a,html,cl='',title='')=>'<button type="button" class="'+cl+'" data-rpl="'+a+'" '+(title?'aria-label="'+text(title)+'" title="'+text(title)+'"':'')+'>'+html+'</button>';
const small=(a,k,title,extra='')=>btn(a,icon(k,17),'small '+extra,title);
function element(id,cl=''){const el=document.createElement('div');el.className='rpl '+cl;el.id=id;return el}
const side=element('rpl-side'),card=element('rpl-warning'),room=element('rpl-room'),dock=element('rpl-dock');
const listPath='/replacements',mixPath=listPath+'/recommendations';
let pageHost=null,pageSize=null,returnPath='/',lastView='',sidebarPane=null;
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
 if(!api||!player)return;
 bindListenProgress(player);
 if(player.origin===api)return;
 try{Object.defineProperty(player,'origin',{configurable:true,get(){return window.Spicetify?.Platform?.PlayerAPI}})}catch{}
}
let tab='all',filter='',selected='',variant=0,detail=false,lookupId='',notice=null,current=null,hidden='';
let listenPanelMode='now';
let job=null,serial=0,audio=null,lastClientError='',requestedRefresh=null,lookupVersion=-1,openFiles=null;
let panelMenu='',panelCue={uri:'',position:0},panelShortcut=null;
let bypassLyricsClick=false;
let lyricsReturnPath='';
let lyricsOpenTimer=0;
const saving=new Set();
const approving=new Set();
const replacementLikes=new Map(),replacementLikePending=new Set();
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
  variant=n>=0?n:preferredPanelVariant(selectedRow())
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
 resumeWaitingReplacement();
 scheduleListenPrefetch();
 if(S){update(true);if(room.isConnected)showRoom(true)}
}
async function status(){
 if(busy)return;
 busy=true;
 try{
  const result=await request('status',{version:offline?-1:state.version});
  if(!result.same)sync(result)
  offline=false;
  await restoreListening()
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
  variant=preferredPanelVariant(selectedRow());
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
  if(room.isConnected&&!mix.active){renderPanel();$('aside',room).scrollTop=0;$('aside input',room)?.focus()}
 }catch{warn('Не удалось получить список файлов из папки music.')}
}
function filePanel(el){
 const {track,files,query}=openFiles;
 el.innerHTML='<div class="rpl-row panelHead">'+small('cancelFile','left','Назад')+'<h2>Свой файл</h2>'+small('exit','close','Закрыть','push')+'</div>'+
  '<b>'+text(track.artist)+' — '+text(track.title)+'</b><div class="message">Выбери запись из Desktop\\music. Она получит приоритет для этого трека.</div>'+
  '<input type="search" aria-label="Поиск по файлам" placeholder="Название или папка" value="'+text(query)+'"><div class="fileList"></div>';
 const input=$('input',el);
 function draw(){
  if(!openFiles)return;
  const q=normKey(input.value);
  openFiles.query=input.value;
  $('.fileList',el).innerHTML=files.filter(f=>normKey(f.artist+' '+f.title+' '+f.name).includes(q)).map(f=>
    btn('bind:'+f.id,'<span class="grow"><b class="cut">'+text(f.artist)+' — '+text(f.title)+'</b><span class="cut muted">'+text(f.name)+'</span></span><span>'+stamp(f.ms)+'</span>','rpl-row file',f.name)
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
function nowPlayingHost(){
 const panel=$('.Root__right-sidebar .main-nowPlayingView-container')||$('.main-nowPlayingView-container')||$('.main-nowPlayingView-mainContainer')||$('#Desktop_PanelContainer_Id [data-testid="now-playing-view"]')||$('[data-testid="now-playing-view"]');
 if(!panel||!panel.isConnected||panel.clientWidth<180||!panel.clientHeight)return null;
 if($('[data-testid="control-button-queue"]')?.getAttribute('aria-pressed')==='true'||
    $('[data-testid="now-playing-view-cinema-button"]')?.getAttribute('aria-pressed')==='true'||document.fullscreenElement)return null;
 return panel
}
function parentSlot(){
 const panel=nowPlayingHost();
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
 if(!current||isListenSession()||row?.blocked||room.isConnected||hidden===current.uri||(!row?.marked&&!rec)){card.remove();return}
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
  card.innerHTML='<div class="rpl-row"><span class="tint">'+icon(marked?'tick':'flag',16,!marked)+'</span><span class="title cut">'+title+'</span>'+(marked?btn('unmark','Отменить','bare push'):small('dismiss','close','Скрыть до обновления версии','push'))+'</div>'+
    '<div class="source cut" title="'+text(rec?'F_ckCensor · '+catalogName(rec.catalog)+' · '+catalogVersion(rec):'')+'">'+reason+'</div>'+
    '<div class="rpl-row"><time class="tint"></time><span class="miniTrack grow"><i></i></span>'+btn(marked?'goto':'mark',icon(marked?'bars':'search',15)+(marked?(ready&&!done?'Сравнить версии':'К заменам'):'Найти оригинал'),'pill')+'</div>';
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
 else if(current?.title&&!isListenSession()&&!offline&&lookupVersion!==state.version){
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
  flag.element.style.display=u&&!inPlayerReview()?'grid':'none'
 }
 mountSide();showCard();if(force)decorate();
}


function releaseDock(){
 dock.remove();sidebarPane=null
}
function placePane(host,pane){
 if(pane.parentElement!==dock)dock.replaceChildren(pane);
 if(dock.parentElement!==host)host.append(dock);
 sidebarPane=pane;
 dock.classList.toggle('mix',pane.classList.contains('mix-now'))
}
function position(){
 if(!room.isConnected||room.hidden)return;
 if(detail||mix.active)room.classList.remove('list-only');
 const folded=room.classList.contains('folded')||room.classList.contains('list-only');
 const host=pageHost&&!folded&&nowPlayingHost(),pane=room.querySelector('aside')||sidebarPane;
 if(host&&pane)placePane(host,pane);
 else if(sidebarPane){
  if(pane===sidebarPane)room.append(pane);
  releaseDock()
 }
 room.classList.toggle('docked',!!host);
 room.classList.toggle('tight',room.clientWidth<(host?700:1020));
 const queue=$('[data-testid="control-button-queue"]')?.getAttribute('aria-pressed')==='true';
 if(queue&&!room.classList.contains('with-queue'))detail=false;
 room.classList.toggle('with-queue',queue);
 room.classList.toggle('narrow',!host&&(queue||room.clientWidth<870));
 room.classList.toggle('detail',detail);room.classList.toggle('list',!detail)
}
function navigatePage(path){
 const history=S?.Platform?.History;
 if(!history?.push)return warn('Переходы Spotify пока недоступны.');
 const loc=history.location;
 if(!loc?.pathname?.startsWith(listPath))returnPath=(loc?.pathname||'/')+(loc?.search||'');
 try{
  if(loc?.pathname!==path)history.push(path);
  else if(pageHost)mountPage(pageHost,true)
 }catch(e){diag('Переход к странице замен '+e.name);warn('Не удалось открыть раздел в Spotify.')}
}
function mountPage(host,force=false){
 if(!host?.isConnected||!S)return;
 const view=host.dataset.view||'list';
 if(pageHost===host&&!force&&lastView===view)return;
 if(pageHost!==host){
  releaseDock();pageHost=host;host.append(room);
  pageSize?.disconnect();
  pageSize=new ResizeObserver(position);pageSize.observe(host)
 }
 lastView=view;panelMenu='';mix.why='';closeMixMenu();
 room.classList.remove('list-only','folded');
 lyricsReturnPath='';side.classList.add('active');card.remove();
 if(job)stopPreview(true);
 mix.active=view==='mix';
 if(!mix.active){mixResize?.disconnect();mix.viewport=null;clearTimeout(coverTimer)}
 if(mix.active){openFiles=null;detail=false;drawMix();loadMix()}
 else showRoom(false);
 diag('Открыт раздел '+(mix.active?'рекомендаций':'замен')+' · '+(dock.isConnected?'панель Spotify':'панель внутри страницы'));
 status()
}
function unmountPage(host){
 dismissTrackMenu();
 if(host!==pageHost)return;
 pageSize?.disconnect();pageSize=null;pageHost=null;lastView='';
 mixResize?.disconnect();mix.viewport=null;clearTimeout(coverTimer);
 mix.active=false;mix.why='';closeMixMenu();panelMenu='';
 room.remove();releaseDock();side.classList.remove('active');
 if(job)stopPreview(true);
 toast.remove();openFiles=null;showCard();syncOutsidePanel()
}
function openRoom(uri){
 openFiles=null;
 if(uri){selected=uri;filter='';tab='all';variant=preferredPanelVariant(known.get(uri))}
 panelMenu='';
 detail=!!uri;
 navigatePage(listPath)
}
function closeRoom(){
 if(pageHost)S.Platform.History.push(returnPath)
}
function rowsFor(scope=tab,query=filter){
 const words=query.trim().toLocaleLowerCase().split(/\s+/);
 return state.rows.filter(t=>(scope==='all'||(scope==='warn'?t.record:t.status===scope))&&words.every(w=>(t.title+' '+t.artist+' '+t.album).toLocaleLowerCase().includes(w)))
}
// Полное прослушивание не выбирает версию и не переводит её в «Готово».
// Версию из каталога без локальной копии служба отдаёт из активного S3/GitHub.
const listenable=v=>v?.kind==='local'||v?.kind==='fcensor';
function listenVariant(t){
 if(!t||t.blocked)return null;
 const preferred=variantById(t,t.chosen)||variantById(t,t.auto);
 if(listenable(preferred)){
  if(preferred.kind==='fcensor'&&!preferred.stored){
   const local=t.variants.find(v=>v.kind==='local'&&v.repo);
   if(local)return local
  }
  return preferred
 }
 if(t.chosen||t.stale)return null;
 return t.variants.find(listenable)||null
}
function replacementEntry(t,v){
 // Строка остаётся в очереди, даже если у неё пока есть только метаданные.
 return {uri:t.uri,source:'replacements',track:t,variant:v||{kind:'pending',id:null,key:null,ms:t.ms}}
}
function replacementQueue(view,uri='',specific=null){
 const queue=[],seen=new Set();
 for(const row of rowsFor(view.tab,view.filter)){
  if(row.blocked||seen.has(row.uri))continue;
  seen.add(row.uri);
  queue.push(replacementEntry(row,row.uri===uri&&specific?specific:listenVariant(row)))
 }
 return queue
}
function sameListenView(){
 return !mix.active&&virtual.active&&virtual.mode==='listen'&&virtual.source==='replacements'&&
  virtual.view&&virtual.view.tab===tab&&virtual.view.filter===filter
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
async function playReplacements(uri='',specific=null,startAtMs=0){
 const candidate=uri?known.get(uri):null;
 const pick=specific||listenVariant(candidate);
 const current=currentListenEntry();
 if(current?.source==='replacements'&&!virtual.ended&&
    (uri?current.uri===uri&&current.variant.id===(pick?.id??null):sameListenView())){
  return toggleMix()
 }
 const view={tab,filter,fullRows:true};
 const queue=replacementQueue(view,uri,pick);
 let index=uri?queue.findIndex(t=>t.uri===uri):queue.findIndex(t=>resolveReplacement(t));
 // Карточку также можно открыть с флажка, даже если строка вне активного фильтра.
 if(index<0&&candidate&&!candidate.blocked&&playableVariant(pick)){
  queue.length=0;queue.push(replacementEntry(candidate,pick));index=0
 }
 if(!queue[index]){info('В этом списке нет записей для прослушивания.');return}
 return startListen(queue,index,{follow:true,view,startAtMs})
}
const equalizer='<i class="mix-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></i>';
function renderRows(){
 const arr=rowsFor();
 if(!arr.some(t=>t.uri===selected)&&(!selected||!detail)){
  selected=arr[0]?.uri||'';variant=preferredPanelVariant(arr[0])
 }
 const html=arr.map((t,index)=>{
  const v=listenVariant(t);
  const number='<span>'+(index+1)+'</span>';
  const control=v?btn('listen:'+t.uri,number+equalizer+icon('play',15,true),'mix-number entry-listen','Слушать «'+t.title+'»'):'<span class="entry-index">'+number+'</span>';
  const cover=control+'<span class="entry-cover">'+art(t)+'</span>';
  const title='<span class="grow"><b class="cut">'+text(t.title)+'</b><span class="cut muted">'+text(t.artist)+'</span></span>';
  return '<div class="grid entry'+(t.uri===selected?' active':'')+'" data-entry="'+text(t.uri)+'">'+
   '<span class="rpl-row">'+cover+btn('pick:'+t.uri,title,'entry-pick',t.artist+' — '+t.title)+'</span>'+
   '<span class="reason cut">'+text(t.reason)+'</span><span class="status rpl-row '+t.status+'">'+icon(statIcons[t.status],16)+
   (t.error?'Ошибка':t.stale?'Обновлено':t.status==='warn'?'В базе':statuses[t.status])+'</span>'+
   btn('trackMenu:'+t.uri,icon('more',18),'entry-details','Меню трека «'+t.title+'»')+'</div>'
 }).join('');
 $('.entries',room).innerHTML=html||'<div class="empty">'+(offline?'Служба замен недоступна.':!state.size?'Жду данные Spotify…':'В этой группе нет треков.')+'</div>';
 $('.listen-start',room).disabled=!arr.some(t=>listenVariant(t));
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
 text(state.refreshError||'')+'<div class="sourceLine"><b>Локальный S3</b> · '+
  (state.localS3===false?'отключён':state.localCount?'В каталоге '+state.localCount.toLocaleString('ru-RU'):'Ожидает импорта каталога')+'</div>'+sources+'</details>'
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
 room.innerHTML='<section><div class="rpl-row head">'+btn('listen',icon('play',22,true),'listen-start','Слушать замены')+'<div class="grow"><h1>Замены</h1><div class="hint">Отмеченные и недоступные треки</div></div>'+btn('mix:open',icon('spark',16)+'<span>Рекомендации</span>','chip on mix-open','Рекомендации')+small('search','search','Поиск')+small('refresh','refresh','Проверить обновления базы')+small('exit','close','Закрыть замены')+'</div>'+
 sourceSummary()+'<div class="rpl-row filters">'+Object.keys(statuses).map(k=>btn('tab:'+k,statuses[k]+' <b>'+(k==='all'?state.rows.length:state.rows.filter(t=>k==='warn'?t.record:t.status===k).length)+'</b>','chip '+(tab===k?'on':''))).join('')+'</div>'+
 '<input aria-label="Поиск по заменам" placeholder="Трек, исполнитель или альбом" value="'+text(filter)+'" '+(filter||isTyping?'':'hidden')+'>'+
 '<div class="grid columns"><span><span class="entry-index">#</span>Название</span><span class="reason">Причина</span><span>Статус</span><span></span></div><div class="entries"></div>'+
 '<div class="about">F_ckCensor · '+catalogName(state.catalogSource)+' · '+(state.count||0)+' записей · хранилищ GitHub '+(state.stores||0)+'<br>Последняя проверка · '+checked+
 '<br>Медиатека Spotify · '+(state.size||0)+' треков. Локальных файлов · '+(state.local||0)+'.</div></section><aside></aside>';
 const search=$('input',room);
 search.oninput=()=>{openFiles=null;panelMenu='';detail=false;filter=search.value;renderRows();renderPanel();position()};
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
icons.saved='M5.5 12.5 10 17l9-10';
icons.more='M4 12h.2M12 12h.2M20 12h.2';
icons.order='M3 5h1M3 12h1M3 19h1M8 5h13M8 12h13M8 19h13';
icons.previous='M5 5v14M19 5 8 12l11 7z';
icons.forward='M19 5v14M5 5l11 7-11 7z';
icons.volume='M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6M19 6q6 6 0 12';
const mix={active:false,loading:false,version:-1,rows:[],examples:{},total:0,hidden:new Set(),saved:new Set(),available:new Set(),why:'',preview:null,upcoming:[],
 query:'',scope:'all',date:'all',selected:'',covers:new Map(),pending:new Set(),menu:'',order:'frequency',shuffled:null};
const mixLabel=t=>t.artist+' — '+t.title;
const mixCount=n=>n.toLocaleString('ru-RU')+' '+(n%100>=11&&n%100<=14?'треков':n%10===1?'трек':[2,3,4].includes(n%10)?'трека':'треков');
const mixDuration=t=>t.ms||mix.covers.get(t.id)?.ms||0;
function mixTotalTime(tracks){
 let ms=0;
 for(const t of tracks){
  const duration=mixDuration(t);
  if(!(duration>0))return '';
  ms+=duration
 }
 if(!ms)return '';
 const s=Math.floor(ms/1000),m=Math.floor(s/60);
 if(m>=60)return ' • '+Math.floor(m/60)+' ч. '+m%60+' мин.';
 return ' • '+(m?m+' мин. ':'')+s%60+' сек.'
}
const mixSorts={frequency:'По числу треков',artist:'По исполнителю',title:'По названию',newcomers:'Сначала новые имена',duets:'Сначала дуэты',added:'Сначала новые записи'};
const mixScopes={all:'Для тебя',saved:'Любимые треки',hidden:'Скрытые'};
const mixDates={all:'Все даты',day:'За 24 часа',week:'За 7 дней',month:'За 30 дней',observed:'Новые с начала наблюдения',unknown:'Без даты'};
const mixCollator=new Intl.Collator('ru',{sensitivity:'base',numeric:true});
const mixKey=s=>normKey(s).replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function mixTracks(){
 const words=normKey(mix.query).split(' ').filter(Boolean);
 let result=mix.rows.filter(t=>{
  if(mix.scope==='saved')return mix.saved.has(t.id);
  if(mix.scope==='hidden')return mix.hidden.has(t.id);
  return !mix.hidden.has(t.id)
 }).filter(t=>!words.length||words.every(w=>normKey(mixLabel(t)).includes(w)));
 if(mix.date==='observed')result=result.filter(t=>t.observed);
 else if(mix.date==='unknown')result=result.filter(t=>!t.added);
 else if(mix.date!=='all'){
  const days={day:1,week:7,month:30}[mix.date]||0;
  const now=Math.floor(Date.now()/1000),since=now-days*86400;
  result=result.filter(t=>t.added>=since&&t.added<=now)
 }
 if(mix.shuffled)return result.sort((a,b)=>(mix.shuffled.get(a.id)??Infinity)-(mix.shuffled.get(b.id)??Infinity));
 const cmp=mixCollator.compare;
 if(mix.order==='artist')result.sort((a,b)=>cmp(a.artist,b.artist)||cmp(a.title,b.title));
 if(mix.order==='title')result.sort((a,b)=>cmp(a.title,b.title)||cmp(a.artist,b.artist));
 if(mix.order==='newcomers')result.sort((a,b)=>a.n-b.n);
 if(mix.order==='duets')result.sort((a,b)=>b.common-a.common);
 if(mix.order==='added')result.sort((a,b)=>(Number(b.added)||0)-(Number(a.added)||0)||cmp(a.title,b.title)||cmp(a.artist,b.artist));
 return result
}
function shuffleMix(){
 if(mix.shuffled){mix.shuffled=null;return}
 const ids=mix.rows.map(t=>t.id);
 shuffleItems(ids);
 mix.shuffled=new Map(ids.map((id,i)=>[id,i]))
}
function shuffleItems(ids){
 for(let i=ids.length-1;i>0;i--){
  const j=Math.floor(Math.random()*(i+1));[ids[i],ids[j]]=[ids[j],ids[i]]
 }
}
const liking=new Set();
let likesGeneration=0;
const linkKey=t=>'rplTrack:'+t.id+':'+mixKey(mixLabel(t));
const localLinks=new WeakMap();
function linkedUri(t){
 let uri=t.spotifyUri;
 if(!uri){
  if(!localLinks.has(t)){
   try{localLinks.set(t,localStorage.getItem(linkKey(t)))}catch{}
  }
  uri=localLinks.get(t)
 }
 return valid(uri)&&uri!==mixUri(t)?uri:null
}
function matchSpotify(t,items){
 const choices=new Map(),artists=mixKey(t.artist).split(' ');
 for(const item of items){
  const song=item?.item?.data||item?.data||item;
  if(!valid(song?.uri)||song.uri===mixUri(t)||mixKey(song.name)!==mixKey(t.title))continue;
  const names=(song.artists?.items||song.artists||[]).map(a=>mixKey(a.profile?.name||a.name));
  if(!names[0]||names[0]!==mixKey(t.artist.split(',')[0])||
    !artists.every(part=>names.join(' ').split(' ').includes(part)))continue;
  const ms=song.duration?.totalMilliseconds||song.duration_ms;
  const delta=ms&&mixDuration(t)?Math.abs(ms-mixDuration(t)):Infinity;
  choices.set(song.uri,delta)
 }
 const best=[...choices].sort((a,b)=>a[1]-b[1]);
 return best.length===1||best.length>1&&best[0][1]<3500&&best[1][1]>4500?best[0][0]:null
}
let searchQuery;
async function searchDefinition(gql){
 if(gql?.Definitions?.searchTracks)return gql.Definitions.searchTracks;
 if(!gql?.Request)return null;
 // Раздел поиска загружается лениво. Берём описание запроса из текущего клиента, без перехода на другую страницу.
 if(!searchQuery)searchQuery=(async()=>{
  const res=await fetch('/xpui-routes-search.js');
  if(!res.ok)return null;
  const id=(await res.text()).match(/\("searchTracks","query","([0-9a-f]+)"/)?.[1];
  return id?{name:'searchTracks',operation:'query',sha256Hash:id,value:null}:null
 })().catch(()=>null);
 return searchQuery
}
async function findSpotifyUri(t){
 const linked=linkedUri(t);
 if(linked)return linked;
 const query=t.artist.split(',')[0]+' '+t.title.replace(/[()[\]]/g,' ').replace(/\s+/g,' ').trim();
 let uri=null;
 const gql=S.GraphQL,definition=await searchDefinition(gql);
 let count=-1,rest=-1;
 if(definition&&gql.Request)try{
  const result=await gql.Request(definition,{searchTerm:query,offset:0,limit:10,includeAudiobooks:false,
   includeEpisodeContentRatingsV2:false,includePreReleases:false,includeAlbumPreReleases:false,
   includeAuthors:false,numberOfTopResults:5});
  const tracks=result?.data?.searchV2?.tracksV2;
  count=tracks?.items?.length??tracks?.itemsV2?.length??-2;
  uri=matchSpotify(t,tracks?.items||tracks?.itemsV2||[])
 }catch(e){diag('Поиск в медиатеке Spotify '+e.name)}
 if(!uri&&S.CosmosAsync?.get){
  const result=await S.CosmosAsync.get('https://api.spotify.com/v1/search?type=track&limit=10&q='+encodeURIComponent(query));
  rest=result?.tracks?.items?.length??-2;
  uri=matchSpotify(t,result?.tracks?.items||[])
 }
 if(!uri)diag('Нет точного совпадения в Spotify · поиск '+count+', API '+rest);
 if(uri){
  localLinks.set(t,uri);
  try{localStorage.setItem(linkKey(t),uri)}catch{}
 }
 return uri
}
async function refreshLikes(){
 const lib=S?.Platform?.LibraryAPI;
 if(!lib?.contains)return;
 const seq=++likesGeneration,rows=mix.rows.filter(linkedUri),saved=new Set();
 try{
  for(let i=0;i<rows.length;i+=100){
   const batch=rows.slice(i,i+100),result=await lib.contains(...batch.map(linkedUri));
   if(seq!==likesGeneration)return;
   if(!Array.isArray(result)||result.length!==batch.length)throw Error('Неполный ответ');
   batch.forEach((t,index)=>{if(result[index]===true)saved.add(t.id)})
  }
  if(saved.size===mix.saved.size&&[...saved].every(id=>mix.saved.has(id)))return;
  mix.saved=saved;
  if(mix.active)drawMix(true);else syncOutsidePanel()
 }catch(e){diag('Проверка любимых треков '+e.name)}
}
async function toggleLiked(t){
 if(liking.has(t.id))return;
 const on=!mix.saved.has(t.id);
 liking.add(t.id);
 try{
  const lib=S.Platform.LibraryAPI,uri=await findSpotifyUri(t);
  if(!uri){warn('Не удалось однозначно определить трек в Spotify. В «Любимых» ничего не изменилось.');return}
  const [present]=await lib.contains(uri);
  if(typeof present!=='boolean')throw Error('Неполный ответ медиатеки');
  if(present!==on){
   await lib[on?'add':'remove']({uris:[uri],silent:true});
   let confirmed=false;
   for(const ms of [0,250,650,1100]){
    if(ms)await sleep(ms);
    if((await lib.contains(uri))[0]===on){confirmed=true;break}
   }
   if(!confirmed)throw Error('Spotify не подтвердил изменение')
  }
  likesGeneration++;
  for(const row of mix.rows)if(row.id===t.id||linkedUri(row)===uri){
   if(on)mix.saved.add(row.id);else mix.saved.delete(row.id)
  }
  if(mix.active)drawMix(true);else syncOutsidePanel();
  if(on)for(const button of $$('[data-rpl="mix:save:'+t.id+'"]'))button.classList.add('rpl-added');
  info(on?'Добавлено в «Любимые треки» Spotify':'Убрано из «Любимых треков» Spotify');
  diag('Любимые треки Spotify · '+(on?'добавлено':'удалено'))
 }catch(e){diag('Изменение любимых треков '+e.name);warn('Не удалось подтвердить изменение в «Любимых треках» Spotify.')}
 finally{liking.delete(t.id)}
}
async function loadMix(){
 if(mix.loading)return;
 mix.loading=true;
 try{
  const result=await request('recommendations');
  mix.rows=result.rows;mix.total=result.total;mix.examples=result.examples;mix.catalogSource=result.catalogSource;
  mix.hidden=new Set(result.hidden);mix.available=new Set(result.available);
  mix.version=result.version;
  refreshLikes();
  if(mix.active)drawMix(true)
 }catch(e){
  if(mix.active)warn('Не удалось обновить рекомендации. Проверь связь со службой замен.');
  diag('Рекомендации '+e.name)
 }finally{mix.loading=false}
}
function mixArt(t,large=false){
 const url=mix.covers.get(t.id)?.cover;
 if(url||t.img)return '<img class="tile" alt="" loading="lazy" src="'+text(url?url+(large?'400x400':'100x100'):t.img)+'">';
 const color=(Number(t.id)%357)||145;
 return '<span class="tile mix-letter" style="--h:'+color+'">'+text(t.artist[0].toUpperCase())+'</span>'
}
async function mixCovers(tracks){
 const ids=tracks.map(t=>t.id).filter(k=>!mix.covers.has(k)&&!mix.pending.has(k));
 if(!ids.length)return;
 ids.forEach(k=>mix.pending.add(k));
 try{
 const covers=await request('mixCovers',{ids});
  for(const k of ids)if(covers[k]){
   mix.covers.set(k,covers[k]);
   const row=mix.rows.find(v=>v.id===k);
   if(row&&!row.album&&covers[k].album)row.album=covers[k].album
  }
  const now=currentMixTrack();
  if(now){
   const entry=currentListenEntry(),cover=covers[now.mixId??now.id];
   if(entry&&cover){
   entry.track={...entry.track,img:cover.cover?cover.cover+'400x400':'',ms:cover.ms||entry.track.ms,
    album:entry.track.album||cover.album||''};
    entry.variant.ms=cover.ms||entry.variant.ms;
    virtual.track=entry.track;
    virtual.item=virtualItem(entry.track,virtual.base,entry.variant.ms,true);
    engine.real=virtualState();refreshEngineState();emitVirtualQueue()
   }
  }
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
 const save=mix.saved.has(id)?small('mix:save:'+id,'saved','Убрать из «Любимых треков» Spotify','mix-control green liked'):
  small('mix:save:'+id,'plus','Добавить в «Любимые треки» Spotify','mix-control');
 return '<div role="listitem" aria-posinset="'+(index+1)+'" aria-setsize="'+mix.list.length+'" class="mix-item main-trackList-trackListRowGrid'+(id===mix.selected?' active':'')+'" data-mix-id="'+id+'">'+
  btn((available?'mix:play:':'mix:pick:')+id,'<span class="'+(index>=999?'long-index':'')+'">'+(index+1)+'</span>'+equalizer+icon(available?'play':'right',15,available),'mix-number',available?'Слушать замену':'Как подключить файл')+
 btn('mix:pick:'+id,'<span data-mix-cover="'+id+'">'+mixArt(t)+'</span><span class="grow"><b class="cut">'+text(t.title)+'</b><span class="cut muted">'+text(t.artist)+'</span></span>'+(available?'<span class="green">'+icon('song',15)+'</span>':''),'mix-track',mixLabel(t))+
  '<span class="mix-freq"><span>'+meter+'</span>'+(t.n?mixCount(t.n):'Новый артист')+'</span>'+remove+save+
  '<span class="mix-time" '+(duration?'':'data-mix-time="'+id+'"')+'>'+(duration?stamp(duration):'—')+'</span>'+
  small('trackMenu:'+id,'more','Меню трека','now-more')+'</div>'
}
icons.mic='M14 4a5 5 0 1 1 6 8 5 5 0 0 1-6-8ZM12 8 3 19l2 2 11-9M4 20l-2 2';
icons.panel='M3 4h18v16H3zM14 4v16M7 9l3 3-3 3';
icons.queue='M3 4h18M3 10h18M3 16h9m4-2v7l5-3.5Z';
function mixReason(t){
 const samples=mix.examples[t.lead]||[];
 const artist=t.artist.split(/, | & | feat\.? | ft\.? | × /i).find(a=>mixKey(a)===t.lead)||t.lead;
 const reason=t.n?'У тебя '+mixCount(t.n)+' с '+text(artist):'Новый артист для тебя';
 return '<div class="now-box mix-reason"><b class="rpl-row">'+icon('library',18)+reason+'</b>'+
  (t.common?'<p>Совместных треков этих артистов в медиатеке — '+t.common+'.</p>':'')+
  samples.map(s=>'<div class="rpl-row">'+art(s)+'<span class="grow"><b class="cut">'+text(s.title)+'</b><span class="muted cut">'+text(s.artist)+'</span></span><span class="green">'+icon('tick',16)+'</span></div>').join('')+'</div>'+
  '<div class="now-source muted">'+(t.added?(t.observed?'Впервые замечен · ':'Дата версии · ')+text(dayLabel(t.added)):'Дата неизвестна')+
  '<br>F_ckCensor · '+catalogName(mix.catalogSource)+' · '+text(t.id)+'</div>'
}
function nextMixTrack(){
 if(!currentMixTrack())return null;
 const queue=virtual.queue;
 for(let i=1;i<queue.length;i++){
  const index=virtual.index+i;
  if(index>=queue.length&&virtual.repeat!==1)break;
  const entry=virtual.entries.get(queue[index%queue.length]);
  if(canQueueEntry(entry))return entry.track
 }
 return null
}
function mixInfo(t,tracks=[]){
 mix.preview=t;
 const index=tracks.findIndex(item=>item.id===t?.id);
 mix.upcoming=index<0?[]:tracks.slice(index+1,index+3);
 syncMixControls()
}
function nextMixRow(t,action){
 return btn(action,'<span data-mix-cover="'+text(t.id)+'">'+mixArt(t)+'</span><span class="grow"><b class="cut">'+text(t.title)+
  '</b><span class="cut muted">'+text(t.artist)+'</span></span>'+icon('play',16,true),'now-next','Включить '+mixLabel(t))
}
// У страницы и обычного экрана Spotify одна и та же карточка.
// При смене страницы списка продолжаем показывать звучащую запись.
function renderNowPlaying(panel,outside=false){
 if(!panel)return;
 const playing=currentMixTrack(),why=mix.why&&mix.rows.find(t=>t.id===mix.why);
 const t=why||playing||mix.preview;
 panel.classList.add('mix-now');
 if(!t){panel.innerHTML='';panel.dataset.nowKey='';return}
 const id=t.id,live=playing?.id===id,next=live&&!why?nextMixTrack():null;
 const after=playing||why?[]:mix.upcoming.filter(item=>mix.available.has(item.id));
 const paused=!live||virtual.paused||virtual.ended,saved=mix.saved.has(id);
 const key=JSON.stringify([outside,id,live,paused,saved,!!why,next?.id,mix.version,t.img,
  mix.covers.get(id)?.cover,next&&mix.covers.get(next.id)?.cover,after.map(item=>item.id),lyricsPlusAvailable()]);
 if(panel.dataset.nowKey===key)return;
 const scroll=panel.dataset.track===id&&panel.dataset.why===String(!!why)?panel.scrollTop:0;
 panel.dataset.nowKey=key;panel.dataset.track=id;panel.dataset.why=String(!!why);
 const head=why?small('mix:now','left','Назад к треку')+
  '<strong class="grow cut">Почему этот трек</strong>':
  (outside?small('mix:locate','panel','Перейти к подборке'):small('mix:back','panel','Свернуть панель'))+
  (live?btn('mix:locate','Рекомендации','grow now-caption','Показать в рекомендациях'):'<strong class="grow cut">Рекомендации</strong>')+
  small('trackMenu:'+id,'more','Меню трека','now-more');
 const control=live?'mix:toggle':'mix:play:'+id;
 const cover='<span class="now-cover large" data-mix-cover="'+text(id)+'">'+mixArt(t,true)+'</span>';
 const title=saved?'Убрать из «Любимых треков» Spotify':'Добавить в «Любимые треки» Spotify';
 const playable=live||mix.available.has(id);
 const nextBlock=next?'<div class="now-box"><div class="rpl-row"><strong class="grow">Далее в очереди</strong>'+
  small('mix:queue','queue','Открыть очередь')+'</div>'+nextMixRow(next,'mix:forward')+'</div>':
  after.length?'<div class="now-box"><strong>Далее в подборке</strong>'+
   after.map(item=>nextMixRow(item,'mix:play:'+item.id)).join('')+'</div>':'';
 panel.innerHTML='<div class="now-head rpl-row">'+head+'</div>'+
  (playable?btn(control,cover+'<span class="now-play">'+icon(paused?'play':'pause',21,true)+'</span>','now-picture',paused?'Воспроизвести':'Пауза'):cover)+
  '<div class="rpl-row now-title"><div class="grow"><h3 title="'+text(t.title)+'">'+text(t.title)+'</h3><span>'+text(t.artist)+'</span></div>'+
  btn('mix:save:'+id,icon(saved?'saved':'plus',22),'small now-save'+(saved?' green':''),title)+'</div>'+
  (why?mixReason(t):!playable?'<div class="now-box muted">Добавь свою запись в папку music на рабочем столе. Имя файла — «'+text(t.id)+'.mp3» или «Исполнитель — Название».</div>':
   (live&&lyricsPlusAvailable()?btn('mix:lyrics',icon('mic',20)+'<strong class="grow">Текст песни</strong>'+icon('right',17),'now-box now-lyrics','Открыть текст в Lyrics Plus'):'')+nextBlock);
 panel.scrollTop=scroll||0
}
function syncOutsidePanel(){
 if(room.isConnected)return;
 const host=currentMixTrack()&&nowPlayingHost();
 if(!host){if(sidebarPane)releaseDock();return}
 const pane=sidebarPane||document.createElement('aside');
 renderNowPlaying(pane,true);placePane(host,pane)
}
function mixMenu(type){
 const lists={sort:mixSorts,scope:mixScopes,date:mixDates};
 const sort=type==='sort';
 const list=lists[type]||mixScopes;
 const current=type==='sort'?(mix.shuffled?'':mix.order):type==='date'?mix.date:mix.scope;
 return '<div class="mix-anchor">'+(sort?
  btn('mix:menu:sort',(mix.shuffled?'Вперемешку':mixSorts[mix.order])+icon('order',19),'mix-sort','Порядок треков'):
  type==='date'?btn('mix:menu:date',icon('clock',18)+'<span>'+text(mixDates[mix.date])+'</span>','mix-sort mix-date'+(mix.date==='all'?'':' green'),'Дата добавления · '+mixDates[mix.date]):
  btn('mix:menu:scope',icon('more',23),'mix-more','Разделы, любимые треки и скрытые'))+
  '<div class="mix-popup '+type+'" hidden>'+Object.entries(list).map(([k,label])=>
   btn('mix:'+type+':'+k,text(label)+(k===current?icon('check',16):''),k===current?'green':'')).join('')+
  (type==='scope'?'<button type="button" data-rpl="mix:stop" hidden>Вернуться к плееру Spotify</button>':'')+'</div></div>'
}
function closeMixMenu(){
 mix.menu='';
 for(const menu of $$('.mix-popup',room))menu.hidden=true
}
document.addEventListener('pointerdown',e=>{if(mix.menu&&!e.target?.closest?.('.mix-anchor'))closeMixMenu()},true);
// В памяти весь список. В DOM оставляем видимую часть и запас с обеих сторон.
const mixRowHeight=56;
let mixResize=null,coverTimer=0;
function mixRange(total,top,height){
 const first=Math.max(0,Math.floor(top/mixRowHeight));
 const start=Math.min(Math.max(0,total-144),Math.max(0,Math.floor(first/32)*32-48));
 return {start,end:Math.min(total,Math.max(start+144,first+Math.ceil(height/mixRowHeight)+48))}
}
function renderMixWindow(){
 const view=mix.viewport;
 if(!mix.active||!view)return;
 const {section,body,tracks}=view;
 const top=Math.max(0,section.scrollTop-(body.offsetTop||0)+100);
 const {start,end}=mixRange(tracks.length,top,section.clientHeight);
 if(view.start!==start||view.end!==end){
  view.start=start;view.end=end;
  body.style.paddingTop=start*mixRowHeight+'px';
  body.style.paddingBottom=(tracks.length-end)*mixRowHeight+'px';
  body.innerHTML=tracks.slice(start,end).map((t,i)=>mixRow(t,start+i)).join('')||
   '<div class="empty">'+(mix.version<0?'Загружаю рекомендации…':mix.query?'Совпадений нет.':mix.date!=='all'?'За выбранный период пополнений нет.':'Здесь пока нет треков.')+'</div>';
  syncMixControls()
 }
 const first=Math.max(0,Math.floor(top/mixRowHeight)-4);
 clearTimeout(coverTimer);
 coverTimer=setTimeout(()=>{
  if(mix.viewport===view&&mix.active)mixCovers(tracks.slice(first,first+32))
 },100)
}
function scrollMixTo(index){
 const view=mix.viewport;
 if(!view||index<0)return;
 const {section,body}=view,top=(body.offsetTop||0)+index*mixRowHeight;
 if(top<section.scrollTop+102||top+mixRowHeight>section.scrollTop+section.clientHeight)
  section.scrollTop=Math.max(0,top-Math.max(106,section.clientHeight/2));
 renderMixWindow()
}
function drawMix(keep=false){
 closeMixMenu();
 const scroll=keep?mix.viewport?.section?.scrollTop:0;
 const tracks=mix.list=mixTracks();
 const selectedTrack=tracks.find(t=>t.id===mix.selected)||tracks[0];
 mix.selected=selectedTrack?.id||'';
 room.classList.add('mix');
 const old=$('.mix-query',room),typing=old&&document.activeElement===old,caret=old?.selectionStart;
 const hint={all:'Треки из каталога замен',saved:'Треки из этой подборки в твоих «Любимых треках» Spotify',hidden:'Здесь можно вернуть трек в подборку'};
 const stack=[tracks[2]||tracks[1],tracks[4]||tracks[3],tracks[0]].filter(Boolean);
 room.innerHTML='<section class="mix-scroll"><div class="mix-hero">'+
  '<div class="rpl-row mix-head">'+btn('mix:return',icon('flag',16)+'Замены','chip')+
  btn('mix:open',icon('spark',16)+'Рекомендации','chip on')+'<span class="grow"></span>'+small('exit','close','Закрыть')+'</div>'+
  '<div class="mix-intro"><h1>'+mixScopes[mix.scope]+'</h1><div class="hint">'+hint[mix.scope]+'</div>'+
 '<div class="hint">'+mixCount(tracks.length)+mixTotalTime(tracks)+' · F_ckCensor · '+catalogName(mix.catalogSource)+'</div></div>'+
  '<div class="mix-stack">'+stack.map(t=>'<span class="large" data-mix-cover="'+t.id+'">'+mixArt(t,true)+'</span>').join('')+'</div></div>'+
  '<div class="rpl-row mix-tools">'+btn('mix:start',icon('play',25,true),'mix-start','Включить по порядку')+
  '<b class="mix-mini cut">'+mixScopes[mix.scope]+'</b>'+
  btn('mix:shuffle',icon('shuffle',28),'mix-shuffle'+(mix.shuffled?' green':''),mix.shuffled?'Вернуть сортировку':'Перемешать всю подборку')+
  mixMenu('scope')+mixMenu('date')+'<span class="grow"></span>'+small('mix:search','search','Найти трек в рекомендациях')+mixMenu('sort')+'</div>'+
  '<input class="mix-query" placeholder="Исполнитель или трек" aria-label="Поиск по рекомендациям" value="'+text(mix.query)+'" '+(typing||mix.query?'':'hidden')+'>'+
  '<div class="mix-lines"><div class="mix-item mix-cols main-trackList-trackListHeaderRow main-trackList-trackListRowGrid"><span>#</span><span>Название</span><span class="mix-freq">У тебя</span><span></span><span></span><span class="mix-time">'+icon('clock',16)+'</span><span></span></div>'+
  '<div class="mix-window" role="list"></div></div></section><aside></aside>';
 const input=$('.mix-query',room);
 input.oninput=()=>{mix.query=input.value;detail=false;drawMix()};
 if(typing){input.focus();input.setSelectionRange(caret,caret)}
 const section=$('.mix-scroll',room),body=$('.mix-window',room);
 const view=mix.viewport={section,body,tracks};
 body.style.minHeight=tracks.length*mixRowHeight+'px';
 section.scrollTop=scroll||0;
 if(!tracks.length)detail=false;
 $('.mix-start',room).disabled=!tracks.some(t=>mix.available.has(t.id))&&!sameMixView();
 mixInfo(selectedTrack,tracks);position();
 const paint=()=>{
  if(view!==mix.viewport)return;
  section.classList.toggle('scrolled',section.scrollTop>=$('.mix-hero',room).offsetHeight);
  renderMixWindow()
 };
 mixResize?.disconnect();mixResize=new ResizeObserver(paint);mixResize.observe(section);
 section.onscroll=paint;
 paint();
 if(mix.locateOnOpen&&tracks.length){scrollMixTo(tracks.indexOf(selectedTrack));mix.locateOnOpen=false}
}
// У рекомендаций нет URI Spotify. Синтетический track-URI не даёт штатному
// интерфейсу упасть на неизвестной локальной записи. Метаданные такой записи
// дописываются в нативную панель, а кнопки остаются штатными.
const uriAlphabet='0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
function mixUri(t){
 const seed='F_ckCensor '+t.id;
 let first=0x811c9dc5,second=0x9e3779b9;
 for(let i=0;i<seed.length;i++){
  const c=seed.charCodeAt(i);
  first=Math.imul(first^c,0x01000193)>>>0;
  second=Math.imul(second^(c+i*31),0x85ebca6b)>>>0
 }
 const part=n=>{let out='';for(let i=0;i<11;i++){out+=uriAlphabet[n%62];n=Math.floor(n/62)}return out};
 return 'spotify:track:'+part(first)+part(second)
}
function mixPlaylist(){
 return mixTracks().filter(t=>mix.available.has(t.id)).map(mixPlayableTrack)
}
function mixPlayableTrack(t){
 const cover=mix.covers.get(t.id)?.cover;
 return {...t,uri:mixUri(t),mixId:t.id,img:cover?cover+'400x400':'',album:'F_ckCensor',ms:mixDuration(t)}
}
function recommendationEntry(t){
 const id=t.mixId??t.id;
 return {uri:t.uri||mixUri(t),source:'mix',track:t,variant:{kind:'mix',id,key:'mix:'+id,ms:mixDuration(t)}}
}
function mixView(){
 return {scope:mix.scope,date:mix.date,query:mix.query,order:mix.order,shuffled:!!mix.shuffled}
}
function sameMixView(){
 if(!isListenSession()||virtual.source!=='mix')return false;
 const view=virtual.view;
 return !view||(view.scope===mix.scope&&view.date===mix.date&&normKey(view.query)===normKey(mix.query))
}
function updateMixQueue(){
 if(!sameMixView())return;
 const current=virtual.uri,previous=virtual.entries?.get(current);
 const entries=new Map(),queue=[];
 for(const t of mixPlaylist()){
  const entry=recommendationEntry(t);entries.set(entry.uri,entry);queue.push(entry.uri)
 }
 if(!entries.has(current)&&previous){
  entries.set(current,previous);queue.splice(Math.max(0,Math.min(virtual.index,queue.length)),0,current)
 }
 virtual.entries=entries;virtual.queue=queue;virtual.index=queue.indexOf(current);
 virtual.view=mixView();
 virtual.originalOrder=null;
 saveListening();
 const entry=entries.get(current);
 if(entry){virtual.track=entry.track;virtual.item=virtualItem(entry.track,virtual.base,entry.variant.ms,true)}
 engine.real=virtualState();refreshEngineState();emitVirtualQueue();syncMixControls();
 scheduleListenPrefetch()
}
function syncMixControls(){
 syncNativeListenUi();
 if(!room.isConnected)syncOutsidePanel();
 const listening=isListenSession(),playing=listening&&!virtual.paused&&!virtual.ended;
 const entry=currentListenEntry(),mixTrack=entry?.source==='mix'?entry.track:null;
 const replacement=entry?.source==='replacements'?entry:null;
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
  set($('.mix-start',room),playing&&sameMixView(),21);
  for(const row of $$('.mix-item[data-mix-id]',room)){
   const current=!!mixTrack&&row.dataset.mixId===String(mixTrack.mixId??mixTrack.id);
   row.classList.toggle('now',current);
   row.classList.toggle('sounding',current&&playing);
   if(mix.available.has(row.dataset.mixId))set($('.mix-number',row),current&&playing,15)
  }
  renderNowPlaying($('aside',room))
 }else if(room.isConnected){
  const start=$('.listen-start',room);
  set(start,playing&&!!replacement&&sameListenView(),22,start?.disabled?'В списке нет записей с аудио':'Слушать замены');
  for(const row of $$('.entry[data-entry]',room)){
   const current=!!replacement&&replacement.uri===row.dataset.entry;
   row.classList.toggle('now',current);
   row.classList.toggle('sounding',current&&playing);
   const control=$('.entry-listen',row);
   if(control){
    if(!control.dataset.label)control.dataset.label=control.title;
    set(control,current&&playing,15,control.dataset.label)
   }
  }
  set($('.listen-full',room),playing&&!!replacement&&replacement.uri===selected&&replacement.variant.id===listenPanelVariant(selectedRow())?.id,16,'Слушать целиком')
  if(isListenSession()&&virtual.source==='replacements'&&listenPanelMode==='now')renderReplacementNow($('aside',room));
  else refreshPanelTransport();
 }
}
function stopMix(){
 if(virtual.active)leaveVirtualSession();
}
function toggleMix(){
 if(!isListenSession())return;
 if(virtual.ended){
  const queue=virtual.queue.map(uri=>virtual.entries?.get(uri)).filter(Boolean);
  if(queue.length)return startListen(queue,0,{follow:true,view:virtual.view});
  return
 }
 return virtual.paused?virtualResume():virtualPause()
}
function stepMix(dir){
 if(isListenSession())return advanceVirtual(dir)
}
function locateMix(explicit=true){
 const t=currentMixTrack();if(!t)return;
 const id=t.mixId??t.id;
 let i=mixTracks().findIndex(r=>r.id===id);
 if(i<0&&!explicit)return;
 if(i<0){
  mix.query='';mix.date='all';mix.scope=mix.hidden.has(id)?'hidden':'all';
  i=mixTracks().findIndex(r=>r.id===id)
 }
 if(i<0)return;
 detail=false;mix.selected=id;
 if(!room.isConnected||!mix.active){mix.locateOnOpen=true;return navigatePage(mixPath)}
 room.classList.remove('folded');
 drawMix(true);scrollMixTo(i)
}
async function playMix(id){
 const current=currentMixTrack();
 if(current&&sameMixView()&&(id==null||String(current.mixId??current.id)===String(id))&&!virtual.ended)return toggleMix();
 const tracks=mixPlaylist(),index=id?tracks.findIndex(t=>String(t.mixId??t.id)===String(id)):0;
 if(!tracks[index]){
  info('В этой подборке пока нет записей с аудио.');return
 }
 return startListen(tracks.map(recommendationEntry),index,{follow:true,view:mixView()})
}
async function mixAction(action,id){
 if(['play','start','toggle','forward','locate'].includes(action))mix.why='';
 if(action==='toggle')return toggleMix();
 if(action==='stop'){
  closeMixMenu();panelMenu='';stopMix();
  if(room.isConnected&&!mix.active)renderPanel();
  return
 }
 if(action==='previous'||action==='forward')return stepMix(action==='previous'?-1:1);
 if(action==='locate')return locateMix();
 if(action==='open')return navigatePage(mixPath);
 if(action==='lyrics'&&currentListenEntry())return openLyricsPlus();
 if(action==='queue')return $('[data-testid="control-button-queue"]')?.click();
 if(action==='why'||action==='now'){
  mix.why=action==='why'?id:'';
  if(mix.active){
   room.classList.remove('folded');detail=true;position();
   renderNowPlaying($('aside',room))
  }else syncOutsidePanel();
  return
 }
 if(!mix.active&&!(action==='save'&&id===currentMixTrack()?.id))return;
 if(action==='return'){detail=false;return navigatePage(listPath)}
 if(action==='back'){detail=false;mix.why='';room.classList.add('folded');position();return}
 if(action==='search'){
  const el=$('.mix-query',room);el.hidden=false;
  const section=mix.viewport?.section;
  if(section)section.scrollTop=Math.min(section.scrollTop,$('.mix-hero',room).offsetHeight);
  el.focus({preventScroll:true});return
 }
 if(action==='menu'){
  const open=mix.menu!==id;closeMixMenu();
  if(open){
   mix.menu=id;$('.mix-popup.'+id,room).hidden=false;
   const stop=$('.mix-popup.scope [data-rpl="mix:stop"]',room);
   if(stop)stop.hidden=!isListenSession()
  }
  return
 }
 if(['scope','sort','date','shuffle'].includes(action)){
  mix.why='';
  if(action==='scope'){mix.scope=id;mix.query=''}
  if(action==='sort'){mix.order=id;mix.shuffled=null}
  if(action==='date'&&Object.hasOwn(mixDates,id))mix.date=id;
  if(action==='shuffle')shuffleMix();
  if(action==='scope'&&id==='saved')refreshLikes();
  if((action==='sort'||action==='shuffle')&&isListenSession()&&virtual.source==='mix')updateMixQueue();
  detail=false;drawMix();return
 }
 if(action==='start'||action==='play')return playMix(id);
 const t=mix.rows.find(t=>t.id===id);
 if(!t)return;
 if(action==='pick'){
  room.classList.remove('folded');mix.why='';mix.selected=id;detail=true;
  for(const row of $$('.mix-item[data-mix-id]',room))row.classList.toggle('active',row.dataset.mixId===id);
  mixInfo(t,mixTracks());$('aside',room).scrollTop=0;position();return
 }
 if(action!=='save'&&action!=='hide')return;
 if(action==='save')return toggleLiked(t);
 const on=!mix.hidden.has(id);
 try{
  const result=await request('mixHide',{id,hide:on});
  mix.hidden=new Set(result.hidden);
  if(isListenSession()&&virtual.source==='mix')updateMixQueue();
  if(mix.active){
   detail=false;
   drawMix(true);
   info(on?'Трек скрыт из подборки':'Трек возвращён в подборку')
  }else syncOutsidePanel()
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
 return '<span class="version-icon '+entry.icon+'">'+icon(entry.icon,20,entry.icon==='cloud')+'</span>'
}
function panelTabs(entries){
 const active=entries.find(entry=>entry.index===variant)||entries[0];
 const overflow=entries.length>4;
 // Оставляем последнюю версию рядом со Spotify для сравнения в один клик.
 if(overflow&&active.index>0)panelShortcut={uri:selected,key:active.v.key};
 const extra=panelShortcut?.uri===selected&&entries.find(e=>e.index>0&&e.v.key===panelShortcut.key);
 const visible=overflow?[entries[0],entries[1],extra||entries[2]]:entries;
 return '<div class="version-tabs" role="group" aria-label="Версии трека">'+visible.map(entry=>{
  const on=entry===active;
  return '<button type="button" class="version-tab'+(on?' on':'')+'" data-rpl="version:'+entry.index+'" aria-pressed="'+on+'" aria-label="'+text(entry.title)+'" title="'+text(entry.title)+'">'+
   panelBadge(entry)+(on||entries.length===2?'<span class="cut">'+text(entry.title)+'</span>':entry.number||'')+'</button>'
 }).join('')+(overflow?btn('panelVersions','+'+(entries.length-visible.length),'version-more','Показать все версии'):'')+'</div>'
}
function panelTransport(t){
 const v=selectedVariant(),candidate=listenPanelVariant(t),original=variant===-1;
 const entry=currentListenEntry();
 const replacement=entry?.source==='replacements'&&entry.uri===t.uri&&candidate&&
  entry.variant.id===candidate.id&&entry.variant.key===candidate.key?virtual:null;
 const native=original&&job?.kind==='original'&&job.uid===t.uri&&job;
 const duration=replacement?virtualDurationMs():(original?t.ms:(candidate?.ms||v?.ms||t.ms));
 const cue=panelCue.uri===t.uri?panelCue.position:bounds(t,duration).point;
 // Если отметка за концом короткой версии, даём прослушать последние секунды.
 const fallback=duration&&cue>=duration?Math.max(0,duration-12000):cue;
 const position=clamp(replacement?virtualPositionMs():native?.started?nativePosMs():fallback,0,duration||0);
 return {
  duration,position,replacement,native,
  playable:original?t.playable:listenable(candidate),
  playing:!!((replacement&&!virtual.paused&&!virtual.ended)||(native&&(native.loading||!nativePaused())))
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
 if(replacement)virtualSeek(position);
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
 await playReplacements(t.uri,candidate,replacement?.ended?0:position)
}
async function switchPanelVersion(t,index){
 if(!t||!Number.isInteger(index)||index< -1||index>=t.variants.length)return;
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
 $('.version-tab.on',room)?.focus({preventScroll:true});
 if(shouldPlay)await togglePanelPlayback(t)
}
function renderPanel(){
 if(mix.active)return;
 const t=known.get(selected),el=$('aside',room);
 if(!el)return;
 if(isListenSession()&&virtual.source==='replacements'&&listenPanelMode==='now'&&currentListenEntry()){
  renderReplacementNow(el);
  syncMixControls();
  return
 }
 el.classList.remove('mix-now');delete el.dataset.listenKey;
 el.classList.toggle('version-panel',!!t&&!t.blocked&&!openFiles);
 if(openFiles){filePanel(el);return}
 const header=(title,extra)=>'<div class="rpl-row panelHead">'+small('list','left','К списку','panelBack')+'<h2>'+title+'</h2>'+extra+'</div>';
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
 const waiting=virtual.source==='replacements'&&virtual.uri===t.uri&&virtual.waitUntil>Date.now();
 const statusLine=waiting?'Жду файл в папке music. Если он появится в течение минуты, трек включится автоматически.':
  t.error?text(t.error):t.stale?'Выбранная запись изменилась. Сравни версии ещё раз.':
  ref?(v.full?(t.approved===v.id?'Полный файл скачан и выбран для этого трека.':'Доступен полный файл: «Подходит · скачать» загрузит и выберет его. Короткие превью не скачиваются и статус не меняют.'):
   'У источника нет публичного полного файла: доступны только карточка и превью. Короткие превью не скачиваются и не заменяют трек.'):
  variant===-1&&!t.playable?'Недоступно в Spotify':
  v&&!playable?(v.kind==='fcensor'&&!v.stored?'Есть в каталоге '+catalogName(v.catalog)+'. В медиатеке нет файла. Добавь его через «Добавить свой файл».':'Аудиофайл пока недоступен'):
  !t.variants.length&&!searching?'Подходящих версий пока нет':'';
 const linkActions=ref?'<div class="rpl-row version-links">'+btn('openLink','Открыть в браузере','pill')+
  btn('copy',icon('copy',15),'pill','Копировать ссылку')+(t.bookmark===v.id?'':btn('remember',icon('plus',15),'pill','Сохранить ссылку'))+'</div>':'';
 let bookmarked=false;
 try{bookmarked=new URL(t.bookmark).protocol==='https:'&&t.bookmark!==v?.id}catch{}
 const savedLink=bookmarked?'<div class="rpl-row version-links">'+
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
 menuBody=(isListenSession()?btn('mix:stop','Вернуться к плееру Spotify','version-choice'):'')+
   (v?btn(chosen?'reset':'reject',chosen?'Отменить выбор':'Не подходит','version-choice'):'')+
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
  '<div class="rpl-row version-popup-head"><b class="grow">'+menuTitle+'</b>'+small('panelDismiss','close','Закрыть меню')+'</div>'+
  '<div class="version-popup-body">'+menuBody+'</div></div></div>':'';
 el.innerHTML=header('Версии трека',small('panelActions','more','Действия'))+
  '<div class="version-cover">'+art(t)+'</div>'+
  '<div class="rpl-row version-track"><div class="grow"><h3 class="cut" title="'+text(t.title)+'">'+text(t.title)+'</h3><span class="cut muted">'+text(t.artist)+'</span></div>'+
  (approving.has(t.uri)?'<span class="muted">Загрузка…</span>':saved)+'</div>'+
  panelTabs(entries)+
  '<div class="version-progress"><div class="version-wave"><div class="version-bars" aria-hidden="true">'+
   Array.from({length:56},(_,i)=>'<i style="height:'+(20+Math.round(Math.abs(Math.sin(i*2.7)*Math.sin(i*.61+1))*70))+'%"></i>').join('')+'</div>'+
   '<input class="version-seek" type="range" min="0" step="100" aria-label="Позиция в записи"></div>'+
   '<div class="rpl-row times"><time class="version-elapsed"></time><time class="version-length"></time></div></div>'+
  '<div class="rpl-row version-transport">'+btn('panelBack10',icon('back10',25),'small','Назад на 10 секунд')+
   btn('panelPlay',icon('play',27,true),'version-play','Воспроизвести')+btn('panelNext10',icon('next10',25),'small','Вперёд на 10 секунд')+'</div>'+
  (statusLine?'<div class="message version-note">'+statusLine+'</div>':'')+difference+linkActions+savedLink+
  '<div class="version-actions">'+(isListenSession()&&virtual.source==='replacements'?action('listenNow','play','Сейчас играет'):'')+
   (waiting?action('cancelWait','close','Отменить ожидание'):'')+
   action('panelVersions','versions','Все версии','<b>'+entries.length+'</b>')+
   action('file','file','Добавить свой файл')+(searching?'<div class="version-searching">'+icon('search',18)+'Поиск идёт…</div>':action('retry','search','Найти ещё'))+'</div>'+popover;
 $('.version-seek',el).oninput=event=>seekPanel(t,Number(event.target.value));
 if(panelMenu==='versions'){
  const body=$('.version-popup-body',el),active=$('.version-choice.active',el);
  if(body&&active)body.scrollTop=active.offsetTop-(body.clientHeight-active.offsetHeight)/2
 }
 refreshPanelTransport();
 syncMixControls()
}

function nextReplacementEntry(){
 const current=currentListenEntry();
 if(current?.source!=='replacements')return null;
 for(let i=1;i<virtual.queue.length;i++){
  const index=virtual.index+i;
  if(index>=virtual.queue.length&&virtual.repeat!==1)break;
  const entry=virtual.entries?.get(virtual.queue[index%virtual.queue.length]);
  if(canQueueEntry(entry))return entry
 }
 return null
}
function nextReplacementRow(entry){
 const t=entry.track;
 return btn('mix:forward','<span>'+art(t)+'</span><span class="grow"><b class="cut">'+text(t.title)+
  '</b><span class="cut muted">'+text(t.artist)+'</span></span>'+icon('play',16,true),'now-next','Включить '+text(t.title))
}
async function refreshReplacementLike(uri){
 if(!valid(uri)||replacementLikes.has(uri)||replacementLikePending.has(uri))return;
 const lib=S?.Platform?.LibraryAPI;
 if(!lib?.contains)return;
 replacementLikePending.add(uri);
 try{
  const [present]=await lib.contains(uri);
  if(typeof present==='boolean'){
   replacementLikes.set(uri,present);
   if(currentListenEntry()?.uri===uri)renderPanel()
  }
 }catch(e){diag('Любимые треки замены '+e.name)}
 finally{replacementLikePending.delete(uri)}
}
async function toggleReplacementLike(){
 const entry=currentListenEntry();
 if(entry?.source!=='replacements')return;
 const lib=S?.Platform?.LibraryAPI;
 if(!lib?.contains||!lib?.add||!lib?.remove){warn('Любимые треки Spotify сейчас недоступны.');return}
 const uri=entry.uri,on=replacementLikes.get(uri)!==true;
 try{
  const [present]=await lib.contains(uri);
  if(present!==on)await lib[on?'add':'remove']({uris:[uri],silent:true});
  replacementLikes.set(uri,on);
  if(isListenSession()&&virtual.source==='replacements')renderPanel()
 }catch(e){diag('Любимые треки замены '+e.name);warn('Не удалось изменить «Любимые треки».')}
}
function renderReplacementNow(panel){
 const entry=isListenSession()&&virtual.source==='replacements'?currentListenEntry():null;
 if(!entry)return false;
 const t=entry.track,uri=entry.uri,paused=virtual.paused||virtual.ended,next=nextReplacementEntry();
 const saved=replacementLikes.get(uri)===true;
 const waiting=virtual.source==='replacements'&&virtual.uri===uri&&virtual.waitUntil>Date.now();
 const key=JSON.stringify([uri,entry.variant?.id,entry.variant?.key,paused,virtual.ended,
  next?.uri,next?.variant?.id,saved,waiting,lyricsPlusAvailable(),t?.img,t?.title,t?.artist]);
 if(panel.dataset.listenKey===key&&panel.classList.contains('mix-now'))return true;
 panel.dataset.listenKey=key;
 panel.classList.remove('version-panel');panel.classList.add('mix-now');
 const head=small('listenVersions','panel','Версии трека')+
  '<strong class="grow cut">Замены</strong>'+small('trackMenu:'+uri,'more','Меню трека','now-more');
 const cover='<span class="now-cover large">'+art(t)+'</span>';
 const title=saved?'Убрать из «Любимых треков» Spotify':'Добавить в «Любимые треки» Spotify';
 const nextBlock=next?'<div class="now-box"><div class="rpl-row"><strong class="grow">Далее в очереди</strong>'+
  small('mix:queue','queue','Открыть очередь')+'</div>'+nextReplacementRow(next)+'</div>':'';
 panel.innerHTML='<div class="now-head rpl-row">'+head+'</div>'+
  btn('mix:toggle',cover+'<span class="now-play">'+icon(paused?'play':'pause',21,true)+'</span>','now-picture',paused?'Воспроизвести':'Пауза')+
  '<div class="rpl-row now-title"><div class="grow"><h3 title="'+text(t.title)+'">'+text(t.title)+'</h3><span>'+text(t.artist)+'</span></div>'+
  btn('listenLike',icon(saved?'saved':'plus',22),'small now-save'+(saved?' green':''),title)+'</div>'+
  (lyricsPlusAvailable()?btn('mix:lyrics',icon('mic',20)+'<strong class="grow">Текст песни</strong>'+icon('right',17),'now-box now-lyrics','Открыть текст в Lyrics Plus'):'')+
  nextBlock+
  (waiting?'<div class="now-box muted">Жду файл в папке music. Если он появится в течение минуты, трек включится автоматически.</div>'+
   btn('cancelWait',icon('close',20)+'<strong class="grow">Отменить ожидание</strong>','now-box now-lyrics','Отменить ожидание'):'')+
  btn('listenVersions',icon('panel',20)+'<strong class="grow">Версии трека</strong>'+icon('right',17),'now-box now-lyrics','Открыть версии трека');
 refreshReplacementLike(uri);
 return true
}

/* ---------- Playback of the chosen or automatic database replacement ---------- */
// The muted-Spotify state/seek bridge is adapted from Tether00/spicetify-my-version (MIT):
// https://github.com/Tether00/spicetify-my-version
const playableVariant=v=>!!v&&(v.kind==='local'||v.kind==='fcensor');
const variantById=(t,id)=>t?.variants?.find(v=>v.id===id);
const isListenSession=()=>virtual.active&&virtual.mode==='listen';
const inPlayerReview=()=>isListenSession()||job?.kind==='original';
function currentListenEntry(){
 return isListenSession()?virtual.entries?.get(virtual.uri)||null:null;
}
function currentMixTrack(){
 const entry=currentListenEntry();
 return entry?.source==='mix'?entry.track:null;
}
function canQueueEntry(entry){
 if(!entry)return false;
 if(entry.source==='mix')return mix.available.has(entry.track?.mixId??entry.variant?.id);
 const row=known.get(entry.uri);
 return !!row&&!row.blocked
}
// Перед запуском сверяем актуальный файл. За время ожидания библиотека
// может найти локальную копию либо присвоить файлу новый внутренний ID.
function resolveReplacement(entry){
 const row=known.get(entry.uri);
 if(!row||row.blocked)return false;
 const previous=entry.variant;
 const exact=row.variants.find(v=>v.key===previous.key&&v.version===previous.version);
 const candidate=listenable(exact)?exact:listenVariant(row);
 entry.track=row;
 if(!listenable(candidate))return false;
 entry.variant=candidate;
 return true
}
function waitForReplacement(entry){
 virtual.waitUntil=Date.now()+60000;
 info('«'+entry.track.title+'» — файла нет в медиатеке. Жду минуту. «Далее» пропустит трек.');
 diag('Ожидание файла в очереди замен · строка '+(virtual.index+1)+' · '+entry.variant.kind);
 if(room.isConnected&&!mix.active&&selected===entry.uri)renderPanel()
}
function cancelReplacementWait(){
 if(!virtual.waitUntil)return;
 virtual.waitUntil=0;
 if(room.isConnected&&!mix.active&&selected===virtual.uri)renderPanel()
}
function resumeWaitingReplacement(){
 const entry=currentListenEntry();
 if(entry?.source!=='replacements'||!virtual.waitUntil||!virtual.deferred)return;
 if(virtual.waitUntil<=Date.now()||!canQueueEntry(entry)||!isLocalOutput()){
  cancelReplacementWait();return
 }
 if(!resolveReplacement(entry))return;
 diag('Файл в очереди замен найден · строка '+(virtual.index+1));
 virtualResume().catch(e=>diag('Продолжение после сканирования '+e.name))
}
function libraryChoice(uri){
 const t=known.get(uri);if(!t)return null;
 const v=variantById(t,t.chosen);
 if(t.blocked)return null;
 if(playableVariant(v))return v;
 const auto=t.auto?variantById(t,t.auto):null;
 return playableVariant(auto)?auto:null;
}
function replacementChoice(uri){
 if(isListenSession()&&virtual.entries?.has(uri))return virtual.entries.get(uri).variant;
 return libraryChoice(uri)
}
let audioContext=null;
function getAudioContext(){
 if(!audioContext)audioContext=new (window.AudioContext||window.webkitAudioContext)();
 return audioContext;
}
const engine={ready:false,api:null,pb:null,events:null,publishState:null,real:null,shown:{pos:0,at:0},nativeSeekAt:0,hold:false,
 userVol:null,load:0,uri:null,key:'',failedKey:'',failedAt:0,bypass:false,volumeHooks:false,
 nativeSetVolume:null,nativeRaise:null,nativeLower:null,nativeSeekTo:null,nativeSeekBy:null,nativePrev:null,
 nativeGetState:null,nativePause:null,nativeResume:null,nativePlay:null,nativeSkipNext:null,nativeQueue:null};
let previewTimer=null,clipSource=null,clipGain=null,pendingSeek=0;
// Недоступный трек не может играть в нативном Spotify. Движок подставляет его
// состояние в PlayerAPI, поэтому им управляет основной плеер, а звук даёт Web Audio.
const virtual={active:false,uri:'',track:null,item:null,base:null,queue:[],index:-1,paused:false,ended:false,positionMs:0,nativeUri:'',
 mode:'',source:'',entries:null,view:null,startAtMs:0,originalOrder:null,repeat:0,deferred:false,waitUntil:0};
let startSequence=0;
const resumeState={key:'',pending:true,reading:false,closing:false,lastWrite:0,failed:false};
function listeningKey(){
 if(!resumeState.key){
  const account=S?.Platform?.Session?.username||S?.Platform?.UserAPI?.user?.username||'local';
  resumeState.key='rplListeningV1:'+account
 }
 return resumeState.key
}
function clearListening(){
 if(resumeState.closing)return;
 resumeState.pending=false;
 try{
  localStorage.removeItem(listeningKey());
  localStorage.removeItem(listeningKey()+':position')
 }catch(e){diag('Сброс сохранённого плеера '+e.name)}
}
function savedEntry(entry){
 // ID локального файла меняется при каждом сканировании. Ключ содержит
 // относительное имя и время изменения именно этой записи.
 return entry.source==='mix'?entry.variant.id:[entry.uri,entry.variant.key,entry.variant.version??null]
}
function saveListening(withQueue=true){
 const current=currentListenEntry();
 if(!current||resumeState.closing)return;
 resumeState.pending=false;
 try{
  const key=listeningKey();
  if(withQueue){
   const encode=uri=>savedEntry(virtual.entries.get(uri));
   const snapshot={source:virtual.source,current:encode(virtual.uri),queue:virtual.queue.map(encode),
    view:virtual.view,repeat:virtual.repeat,order:virtual.originalOrder?.map(encode)};
   localStorage.setItem(key,JSON.stringify(snapshot))
  }
  const position=virtual.ended?0:Math.round(virtualPositionMs());
  localStorage.setItem(key+':position',JSON.stringify({current:savedEntry(current),position,ms:virtualDurationMs()}));
  resumeState.lastWrite=Date.now();resumeState.failed=false
 }catch(e){
  if(!resumeState.failed)diag('Сохранение очереди '+e.name);
  resumeState.failed=true;resumeState.lastWrite=Date.now()
 }
}
function restoreQueue(snapshot){
 const recommendations=snapshot.source==='mix'?new Map(mix.rows.map(t=>[t.id,t])):null;
 const entries=new Map(),byId=new Map();
 for(const ref of snapshot.queue){
  let entry;
  if(recommendations){
   const t=recommendations.get(ref);
   if(t&&mix.available.has(ref))entry=recommendationEntry(mixPlayableTrack(t))
  }else if(Array.isArray(ref)){
   const [uri,key,version]=ref,t=known.get(uri);
   const v=t?.variants?.find(item=>item.key===key&&(item.version??null)===version);
   if(t&&!t.blocked){
    if(playableVariant(v))entry=replacementEntry(t,v);
    else if(key===null||uri!==snapshot.current?.[0])entry=replacementEntry(t,listenVariant(t))
   }
  }
  if(entry){
   entries.set(entry.uri,entry);
   byId.set(JSON.stringify(ref),entry.uri)
  }
 }
 const uri=byId.get(JSON.stringify(snapshot.current));
 if(!uri)return null;
 // После обновления восстанавливаем строки, которые старая очередь пропустила.
 const view=snapshot.view;
 if(!recommendations&&view&&!view.fullRows&&!snapshot.order&&Object.hasOwn(statuses,view.tab)){
  const rows=replacementQueue(view);
  if(rows.some(row=>row.uri===uri)){
   const full=new Map(rows.map(row=>[row.uri,entries.get(row.uri)||row]));
   view.fullRows=true;
   return {entries:full,entry:full.get(uri),queue:[...full.keys()],originalOrder:null}
  }
 }
 const order=Array.isArray(snapshot.order)?snapshot.order.map(ref=>byId.get(JSON.stringify(ref))).filter(Boolean):[];
 const originalOrder=order.length===entries.size&&new Set(order).size===entries.size?order:null;
 return {entries,entry:entries.get(uri),queue:[...entries.keys()],originalOrder}
}
async function restoreListening(){
 if(!engine.ready||!resumeState.pending||resumeState.reading||offline||state.version<0)return;
 if(virtual.active||job||!isLocalOutput())return;
 resumeState.reading=true;
 try{
  const key=listeningKey();
  const snapshot=JSON.parse(localStorage.getItem(key)||'null');
  if(!snapshot){resumeState.pending=false;return}
  if(!['mix','replacements'].includes(snapshot.source)||!Array.isArray(snapshot.queue)){
   clearListening();return
  }
  if(state.localReady===false)return;
  if(snapshot.source==='mix'&&mix.version!==state.mixVersion){
   await loadMix();
   if(mix.loading||mix.version!==state.mixVersion)return
  }
  if(!resumeState.pending||virtual.active||job||!isLocalOutput())return;
  const native=engine.nativeGetState?.();
  if(native?.isPaused===false){clearListening();return}
  const restored=restoreQueue(snapshot);
  if(!restored){
   // Пока доступен только резервный каталог, выбранная запись S3 может отсутствовать.
   if(state.refreshing||state.catalogSource==='github')return;
   diag('Сохранённая версия больше недоступна');clearListening();return
  }
  const {entry,entries,queue,originalOrder}=restored;
  const saved=JSON.parse(localStorage.getItem(key+':position')||'null');
  const matched=JSON.stringify(saved?.current)===JSON.stringify(snapshot.current);
  if(matched&&Number.isFinite(saved.ms)&&saved.ms>1)entry.variant={...entry.variant,ms:saved.ms};
  const duration=entry.variant.ms||entry.track.ms||0;
  const position=matched?clamp(saved.position,0,Math.max(0,duration-100)):0;
  const ok=await startVirtual(entry.track,{mode:'listen',source:entry.source,entries,queue,
   index:queue.indexOf(entry.uri),view:snapshot.view,restoring:true,originalOrder,repeat:snapshot.repeat,startAtMs:position});
  if(!ok||currentListenEntry()!==entry)return;
  resumeState.pending=false;
  if(!room.isConnected){
   if(entry.source==='mix'){
    const view=snapshot.view||{};
    if(Object.hasOwn(mixScopes,view.scope))mix.scope=view.scope;
    if(Object.hasOwn(mixDates,view.date))mix.date=view.date;
    if(Object.hasOwn(mixSorts,view.order))mix.order=view.order;
    if(view.shuffled){
     const order=originalOrder||queue;
     mix.shuffled=new Map(order.map((uri,index)=>[entries.get(uri).track.id,index]))
    }
    mix.query=String(view.query||'');mix.selected=entry.track.id;
    mix.locateOnOpen=true
   }else{
    selected=entry.uri;
    variant=entry.track.variants.findIndex(v=>v.id===entry.variant.id);
    if(Object.hasOwn(statuses,snapshot.view?.tab)){
     tab=snapshot.view.tab;filter=String(snapshot.view.filter||'');
     if(!rowsFor().some(t=>t.uri===selected)){tab='all';filter=''}
    }
   }
  }
  diag('Плеер восстановлен на паузе · '+entry.source+' · '+stamp(position)+' · записей '+queue.length)
 }catch(e){
  diag('Восстановление плеера '+e.name);
  if(e.name==='SyntaxError')clearListening()
 }finally{resumeState.reading=false}
}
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
 if(!engine.publishState||!engine.real)return;
 if(virtual.active)engine.real=virtualState();
 try{engine.publishState(rewriteState(engine.real))}catch{}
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
function virtualItem(t,base,ms,withLyrics=false){
 const bi=base?.item||{},img=t.img||'';
 const artists=String(t.artist||'').split(',').map(s=>s.trim()).filter(Boolean);
 const duration=Math.max(1,Number(ms)||Number(t.ms)||1);
 // Lyrics Plus читает ISRC и нумерованные поля исполнителей. Они относятся
 // к прежней записи Spotify и могут увести поиск к чужому тексту.
 const artistMeta={};
 artists.forEach((name,index)=>{
  const suffix=index?':'+index:'';
  artistMeta['artist_name'+suffix]=name;
  artistMeta['artist_uri'+suffix]=''
 });
 return {...bi,uri:t.uri,uid:t.uri,name:t.title,type:'track',external_ids:{},
  duration:{milliseconds:duration},isExplicit:false,isPlayable:true,isLocal:false,
  artists:artists.map(name=>({type:'artist',uri:'',name})),
  album:{...(bi.album||{}),uri:'',name:t.album||'',images:img?[{url:img,label:'standard'}]:[]},
  metadata:{title:t.title,artist_name:'',...artistMeta,album_title:t.album||'',
   duration:String(duration),requested_uri:t.uri,artist_uri:'',album_uri:'',album_artist:'',
   album_artist_name:t.artist||'',image_url:img,image_large_url:img,image_small_url:img,image_xlarge_url:img,
   has_lyrics:withLyrics?'true':'false',media_type:'audio','media.type':'audio',provider:'context',track_player:'audio'}};
}
function virtualDurationMs(){
 const t=virtual.track||{},v=replacementChoice(virtual.uri)||variantById(t,t.chosen);
 return Math.max(1,Number(audio&&engine.uri===virtual.uri?audio.duration*1000:0)||Number(v?.ms||t.record?.ms||t.ms)||0);
}
function virtualPositionMs(){
 const d=virtualDurationMs();
 if(audio&&engine.uri===virtual.uri)return Math.max(0,Math.min(d,audio.currentTime*1000));
 return Math.max(0,Math.min(d,virtual.positionMs||0));
}
// Lyrics Plus читает время через Spicetify.Player. В части версий клиента
// эти методы используют _state приостановленного трека, минуя PlayerAPI.getState().
const linkedPlayers=new WeakSet();
function bindListenProgress(player){
 if(linkedPlayers.has(player))return;
 linkedPlayers.add(player);
 const methods={
  getProgress:virtualPositionMs,
  getDuration:virtualDurationMs,
  getProgressPercent:()=>virtualPositionMs()/virtualDurationMs(),
  isPlaying:()=>!virtual.paused&&!virtual.ended,
  getShuffle:()=>!!virtual.originalOrder,
  getRepeat:()=>virtual.repeat,
  toggleShuffle:()=>setListenShuffle(!virtual.originalOrder),
  toggleRepeat:()=>engine.api.setRepeat?.((virtual.repeat+1)%3),
  seek:pos=>virtualSeek(!Number.isInteger(pos)&&pos>=0&&pos<=1?pos*virtualDurationMs():pos)
 };
 for(const [name,read] of Object.entries(methods)){
  const native=player[name];
  if(typeof native!=='function')continue;
  try{
   player[name]=function(...args){
    return isListenSession()?read(...args):native.apply(this,args)
   }
  }catch(e){diag('Интеграция Spicetify.Player.'+name+' '+e.name)}
 }
}
function virtualState(){
 const d=virtualDurationMs(),pos=virtualPositionMs();
 const item={...(virtual.item||{}),duration:{milliseconds:d},
  metadata:{...(virtual.item?.metadata||{}),duration:String(Math.round(d))}};
 const restrictions={...(virtual.base?.restrictions||{}),
  canPause:!virtual.paused,canResume:!!virtual.paused,
  disallowPausingReasons:virtual.paused?['already_paused']:[],
  disallowResumingReasons:virtual.paused?[]:['already_playing']};
 const playback={};
 if(isListenSession()){
  playback.shuffle=!!virtual.originalOrder;
  playback.repeat=virtual.repeat;
  Object.assign(restrictions,{canSeek:true,canSkipNext:true,canSkipPrev:true,
   disallowSeekingReasons:[],disallowSkippingNextReasons:[],disallowSkippingPrevReasons:[],
   disallowTogglingRepeatContextReasons:[],disallowTogglingRepeatTrackReasons:[],disallowTogglingShuffleReasons:[]})
 }
 return {...(virtual.base||{}),...playback,timestamp:Date.now(),positionAsOfTimestamp:pos,duration:d,
  isPaused:!!virtual.paused,is_paused:!!virtual.paused,isBuffering:false,restrictions,item};
}
function setListenShuffle(on){
 if(!!virtual.originalOrder===!!on)return;
 if(on){
  virtual.originalOrder=virtual.queue.slice();
  const next=virtual.queue.slice(virtual.index+1);
  shuffleItems(next);
  virtual.queue=virtual.queue.slice(0,virtual.index+1).concat(next)
 }else{
  virtual.queue=virtual.originalOrder;
  virtual.originalOrder=null;
  virtual.index=virtual.queue.indexOf(virtual.uri)
 }
 saveListening();refreshEngineState();emitVirtualQueue();syncMixControls();
 scheduleListenPrefetch()
}
function virtualPause(){
 if(!virtual.active)return;
 cancelReplacementWait();
 virtual.positionMs=virtualPositionMs();virtual.paused=true;
 if(audio)audio.pause();
 saveListening(false);
 refreshEngineState();update(true);syncMixControls();
}
async function virtualResume(){
 if(!virtual.active)return;
 const entry=currentListenEntry();
 if(virtual.deferred&&entry?.source==='replacements'){
  if(!canQueueEntry(entry)){warn('Эта замена больше недоступна.');return}
  if(!resolveReplacement(entry)){waitForReplacement(entry);return}
  virtual.track=entry.track;
  virtual.item=virtualItem(entry.track,virtual.base,entry.variant.ms,true);
  saveListening();
  if(selected===entry.uri)variant=entry.track.variants.findIndex(v=>v.id===entry.variant.id)
 }
 virtual.waitUntil=0;
 virtual.deferred=false;
 if(virtual.ended){virtual.ended=false;virtual.positionMs=0;engine.hold=false;if(audio)engineSeek(0)}
 virtual.paused=false;
 await getAudioContext().resume().catch(()=>{});
 if(audio){engine.hold=false;audio.play()}
 refreshEngineState();engineTick();update(true);syncMixControls();
 scheduleListenPrefetch()
}
function virtualSeek(ms){
 if(!virtual.active)return;
 const d=virtualDurationMs(),pos=Math.max(0,Math.min(d,Number(ms)||0));
 virtual.ended=false;
 if(audio&&engine.uri===virtual.uri){
  engine.hold=false;audio.currentTime=pos/1000;if(!virtual.paused)audio.play();
 }else virtual.positionMs=pos;
 saveListening(false);
 refreshEngineState();syncMixControls();
}
function finishVirtual(){
 if(!virtual.active)return false;
 virtual.positionMs=virtualDurationMs();virtual.paused=true;virtual.ended=true;engine.hold=true;
 if(audio)audio.pause();
 saveListening(false);
 refreshEngineState();update(true);syncMixControls();return true;
}
function leaveVirtualSession(silent=false){
 startSequence++;
 if(!virtual.active)return;
 const wasListen=virtual.mode==='listen';
 // Пока виртуальная сессия активна, нативный базовый слот остаётся на паузе.
 // Забираем его до очистки virtual.base.
 const st=engine.nativeGetState?.()||null;
 if(wasListen)clearListening();
 if(virtualQueueTimer){clearTimeout(virtualQueueTimer);virtualQueueTimer=0}
 virtual.active=false;virtual.paused=true;virtual.ended=false;virtual.positionMs=0;virtual.uri='';virtual.track=null;virtual.item=null;
 virtual.queue=[];virtual.index=-1;virtual.mode='';virtual.source='';virtual.entries=null;virtual.view=null;virtual.startAtMs=0;
 virtual.originalOrder=null;virtual.repeat=0;virtual.deferred=false;virtual.waitUntil=0;
 document.body.classList.remove('rpl-virtual-active','rpl-listen');
 engine.load++;engine.uri=null;engine.key='';engine.hold=false;
 if(audio){audio.close();audio=null}
 listenPrefetch=null;
 releaseEngineVolume();
 if(st){engine.real=st;if(!silent)refreshEngineState()}
 if(wasListen)restoreNativeQueue();
 if(!silent){update(true);syncMixControls()}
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
 const mode=opts.mode==='listen'?'listen':'replace';
 const entry=mode==='listen'?(opts.entry||opts.entries?.get(t?.uri)):null;
 const initialChoice=mode==='listen'?entry?.variant:libraryChoice(t?.uri);
 if(!t?.uri||!initialChoice)return false;
 if(!engine.ready){warn('Плеер Spotify ещё запускается. Повтори через секунду.');return false}
 const source=mode==='listen'?(opts.source||entry?.source||'replacements'):'';
 const continuing=mode==='listen'&&isListenSession()&&virtual.entries===opts.entries;
 if(virtual.active&&virtual.uri===t.uri&&virtual.mode===mode&&(mode!=='listen'||continuing)){
  if(virtual.paused||virtual.ended)await virtualResume();else refreshEngineState();
  return true
 }
 // Пауза нужна один раз при переходе из Spotify. «Далее», автопереход
 // и смена раздела меняют только наш источник внутри уже занятого плеера.
 const handoff=virtual.active;
 const restore=handoff?virtual.restore:(engine.nativeGetState?.()?.isPaused===false);
 const base=handoff?virtual.base:null;
 if(handoff&&virtual.mode!==mode)leaveVirtualSession(true);
 const starting=++startSequence;
 stopPreview(true);
 let underlying=handoff?base:engine.nativeGetState?.()||null;
 if(opts.restoring&&underlying?.isPaused===false)return false;
 const queue=mode==='listen'
  ?(Array.isArray(opts.queue)&&opts.queue.length?opts.queue.slice():[t.uri])
  :(Array.isArray(opts.queue)&&opts.queue.length?opts.queue.slice():collectVirtualQueue(t.uri));
 if(!queue.includes(t.uri))queue.push(t.uri);
 const index=Number.isInteger(opts.index)&&opts.index>=0&&opts.index<queue.length?opts.index:queue.indexOf(t.uri);
 const entries=mode==='listen'?(opts.entries||new Map([[t.uri,entry]])):null;
 // Проверяем только фоновый поток Spotify. Текущая замена сама звучит
 // через Web Audio и не требует дополнительной команды pause.
 if(!handoff&&underlying?.isPaused===false){
  try{await engine.nativePause?.()}
  catch(e){
   if(starting===startSequence){
    diag('Пауза перед запуском проигрывателя '+e.name);
    warn('Не удалось переключить трек. Spotify продолжает воспроизведение.')
   }
   return false
  }
  for(let i=0;i<40&&engine.nativeGetState?.()?.isPaused===false;i++){
   if(starting!==startSequence)return false;
   await sleep(40)
  }
 }
 if(starting!==startSequence)return false;
 if(!handoff){
  const paused=engine.nativeGetState?.();
  if(underlying?.item?.uri!==paused?.item?.uri)return false;
  if(paused?.isPaused===false){
   diag('Запуск отменён: Spotify продолжает воспроизведение · '+(source||mode));
   warn('Не удалось переключить трек. Spotify продолжает воспроизведение.');return false
  }
  underlying=paused||underlying
 }
 if(mode==='listen'&&!engine.nativeQueue)engine.nativeQueue=nativeQueueFallback();
 const missing=entry?.source==='replacements'&&!opts.restoring&&!resolveReplacement(entry);
 if(entry)t=entry.track;
 virtual.restore=restore;
 if(!continuing){
  virtual.originalOrder=opts.originalOrder||null;
  virtual.repeat=opts.restoring&&[0,1,2].includes(opts.repeat)?opts.repeat:Number(underlying?.repeat)||0
 }
 virtual.active=true;virtual.mode=mode;virtual.source=source;virtual.entries=entries;virtual.view=opts.view||null;
 virtual.uri=t.uri;virtual.track=t;virtual.base={...underlying,isPaused:true,is_paused:true};
 virtual.nativeUri=underlying?.item?.uri||'';
 virtual.item=virtualItem(t,virtual.base,mode==='listen'?entry?.variant?.ms:t.ms,mode==='listen');
 virtual.waitUntil=0;virtual.deferred=!!opts.restoring||missing;
 virtual.queue=queue;virtual.index=index;virtual.paused=virtual.deferred;virtual.ended=false;
 virtual.positionMs=Math.max(0,Number(opts.startAtMs)||0);virtual.startAtMs=virtual.positionMs;
 document.body.classList.add('rpl-virtual-active');
 document.body.classList.toggle('rpl-listen',mode==='listen');
 engine.failedKey='';engine.failedAt=0;
 engine.load++;engine.uri=null;engine.key='';engine.hold=false;
 if(audio){audio.close();audio=null}
 prefetch=null;prefetchBusy='';
 releaseEngineVolume();
 engine.real=virtualState();
 refreshEngineState();engineTick();update(true);
 if(mode==='listen'){
  if(missing)waitForReplacement(entry);
  if(!opts.restoring)saveListening();
  emitVirtualQueue();queueRefreshLater();
  if(source==='mix'&&!t.img)mixCovers([t])
 }else if(resumeState.pending)clearListening();
 syncMixControls();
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
 if(step<0&&virtualPositionMs()>3000){virtualSeek(0);return true}
 if(virtual.mode==='listen'){
  const size=virtual.queue.length;
  for(let offset=1;offset<=size;offset++){
   let i=virtual.index+step*offset;
   if((i<0||i>=size)&&virtual.repeat!==1)break;
   i=(i+size)%size;
   const entry=virtual.entries?.get(virtual.queue[i]);
   if(!canQueueEntry(entry))continue;
   if(i===virtual.index){virtualSeek(0);return true}
   const follow=listenFollows();
   const ok=await startVirtual(entry.track,{mode:'listen',source:virtual.source,entries:virtual.entries,queue:virtual.queue,index:i,view:virtual.view});
   if(ok&&follow)followListenCurrent(entry);
   return ok
  }
  if(step>0)return finishVirtual();
  engineSeek(0);return true
 }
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
async function startListen(queue,index,opts={}){
 const entry=queue?.[index];
 if(!canQueueEntry(entry))return false;
 if(!engine.ready){warn('Плеер Spotify ещё запускается. Повтори через секунду.');return false}
 if(!isLocalOutput()){warn('Выбери этот компьютер в меню устройств Spotify.');return false}
 const entries=new Map(queue.map(item=>[item.uri,item]));
 const ok=await startVirtual(entry.track,{mode:'listen',source:entry.source,entries,
  queue:queue.map(item=>item.uri),index,view:opts.view||null,startAtMs:opts.startAtMs||0});
 if(ok&&entry.source==='replacements')listenPanelMode='now';
 if(ok&&opts.follow)followListenCurrent(entry);
 return ok
}
function followListenCurrent(entry){
 if(!entry)return;
 if(entry.source==='mix'){
  if(!mix.active)return;
  const id=entry.track.mixId??entry.variant?.id,i=mixTracks().findIndex(row=>row.id===id);
  if(i<0)return;
  mix.selected=id;drawMix(true);scrollMixTo(i);
  return
 }
 if(!room.isConnected||mix.active||openFiles||document.activeElement?.matches?.('#rpl-room input,#rpl-dock input'))return;
 if(virtual.view&&(virtual.view.tab!==tab||virtual.view.filter!==filter))return;
 const row=known.get(entry.uri);if(!row)return;
 selected=entry.uri;variant=row.variants.findIndex(v=>v.id===entry.variant.id);
 if(variant<0)variant=preferredPanelVariant(row);
 showRoom(true);$('.entry.now',room)?.scrollIntoView?.({block:'nearest'})
}
function listenFollows(){
 if(!isListenSession())return false;
 if(virtual.source==='mix'){
  const t=currentMixTrack();
  return !!t&&mix.active&&mix.selected===String(t.mixId??t.id)&&!mix.menu&&
   !document.activeElement?.matches?.('.mix-query')
 }
 const entry=currentListenEntry();
 return !mix.active&&!openFiles&&selected===virtual.uri&&
  (entry?.variant.kind==='pending'||listenPanelVariant(selectedRow())?.id===entry?.variant?.id)
}
let syntheticQueueEmit=0;
let virtualQueueTimer=0;
function queueRefreshLater(){
 if(!isListenSession())return;
 clearTimeout(virtualQueueTimer);
 virtualQueueTimer=setTimeout(()=>{
  virtualQueueTimer=0;
  if(isListenSession())emitVirtualQueue()
 },700)
}
function nativeQueueFallback(){
 try{
  const state=engine.nativeGetState?.();
  if(!state?.item)return null;
  const next=(S?.Queue?.nextTracks||[]).map(item=>item?.contextTrack||item?.track||item).filter(Boolean);
  return {current:state.item,queued:[],nextUp:next}
 }catch{return null}
}
function emitVirtualQueue(){
 if(!isListenSession()||!engine.events)return;
 const queued=[];
 for(let i=virtual.index+1;i<virtual.queue.length&&queued.length<100;i++){
  const entry=virtual.entries?.get(virtual.queue[i]);
  if(!canQueueEntry(entry))continue;
  queued.push(virtualItem(entry.track,virtual.base,entry.variant?.ms,true))
 }
 syntheticQueueEmit++;
 try{engine.events.emit('queue_update',{current:virtual.item,queued,nextUp:[]})}
 catch(e){diag('Очередь прослушивания '+e.name)}
 finally{syntheticQueueEmit--}
}
function restoreNativeQueue(){
 if(!engine.events)return;
 const data=engine.nativeQueue||nativeQueueFallback();
 if(!data)return;
 syntheticQueueEmit++;
 try{engine.events.emit('queue_update',data)}
 catch(e){diag('Возврат очереди Spotify '+e.name)}
 finally{syntheticQueueEmit--}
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
// В виртуальной очереди следующая запись тоже может быть из S3. Держим один
// готовый буфер (или его запрос), чтобы переход не ждал сеть и декодирование.
let listenPrefetch=null;
const audioVariantKey=v=>[v?.kind||'',v?.id||'',v?.key||'',v?.version??'',v?.storage||''].join('\u0001');
function listenAudioRequest(uri,variant){
 return variant.kind==='mix'?request('mixAudio',{id:variant.id},true)
  :request('listenAudio',{uri,id:variant.id,key:variant.key,version:variant.version},true)
}
function nextListenEntry(){
 if(!isListenSession()||!virtual.entries?.size)return null;
 const size=virtual.queue.length;
 for(let offset=1;offset<size;offset++){
  let index=virtual.index+offset;
  if(index>=size&&virtual.repeat!==1)break;
  index%=size;
  const entry=virtual.entries.get(virtual.queue[index]);
  if(!entry)continue;
  if(entry.source==='mix'){
   if(mix.available.has(entry.track?.mixId??entry.variant?.id))return entry
  }else if(resolveReplacement(entry))return entry
 }
 return null
}
function scheduleListenPrefetch(){
 if(!isListenSession()||virtual.deferred||!engine.ready)return;
 const entry=nextListenEntry();
 if(!entry){listenPrefetch=null;return}
 const variant=entry.variant,key=entry.uri+'\u0002'+audioVariantKey(variant);
 if(listenPrefetch?.key===key)return;
 const slot={key,uri:entry.uri,variantKey:audioVariantKey(variant),raw:null,buffer:null,promise:null};
 listenPrefetch=slot;
 // Короткие записи декодируем сразу: при переходе останется только запустить
 // готовый AudioBuffer. Длинные миксы не держим в памяти целиком.
 const decode=!(Number(variant.ms)>6*60*1000);
 const promise=listenAudioRequest(entry.uri,variant).then(async raw=>{
  let buffer=null;
  if(decode)try{buffer=await getAudioContext().decodeAudioData(raw.slice(0))}catch{}
  return {raw,buffer}
 });
 slot.promise=promise;
 promise.then(result=>{
  if(listenPrefetch!==slot)return;
  slot.raw=result.raw;slot.buffer=result.buffer;slot.promise=null
 },error=>{
  if(listenPrefetch!==slot)return;
  listenPrefetch=null;diag('Предзагрузка следующего трека '+error.name)
 })
}
async function takeListenPrefetch(uri,variant){
 const slot=listenPrefetch;
 if(!slot||slot.uri!==uri||slot.variantKey!==audioVariantKey(variant))return null;
 listenPrefetch=null;
 return slot.raw?{raw:slot.raw,buffer:slot.buffer}:slot.promise?await slot.promise:null
}
function attachEngineAudio(buffer,at,variant){
 audio?.close();engine.hold=false;
 const a=audio=bufferPlayer(buffer,volumeGain(engine.userVol??1));
 a.currentTime=at;
 a.onended=()=>{
  if(audio!==a)return;
  if((isListenSession()?virtual.repeat:engine.real?.repeat)===2)return engineSeek(0);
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
 if(isListenSession())return;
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
  let raw=null,prefetched=null;
  const listen=isListenSession();
  if(listen){
   try{prefetched=await takeListenPrefetch(uri,variant)}
   catch(error){diag('Предзагрузка не удалась, запрашиваю звук заново · '+error.name)}
   if(!prefetched?.buffer)raw=prefetched?.raw??await listenAudioRequest(uri,variant)
  }
  else if(!virtual.active&&prefetch&&prefetch.uri===uri&&prefetch.key===variant.key){raw=prefetch.raw;prefetch=null}
  else raw=await request('audio',{uri,id:variant.id,clip:false,start:0},true);
  if(token!==engine.load||engine.uri!==uri||replacementChoice(uri)?.key!==variant.key)return;
  const buffer=prefetched?.buffer||await getAudioContext().decodeAudioData(raw.slice(0));
  if(token!==engine.load||engine.uri!==uri||replacementChoice(uri)?.key!==variant.key)return;
  const state=nativeState()||engine.real;
  const pos=virtual.active?Math.max(0,Math.min(buffer.duration,(virtual.positionMs||0)/1000)):Math.max(0,Math.min(buffer.duration,nativePos(state)/1000));
  holdEngineVolume();
  attachEngineAudio(buffer,virtual.active||pos>=2?pos:0,variant);
 if(!nativePaused())audio.play();
 reportPlayback(uri,variant);
 refreshEngineState();
 if(isListenSession()){saveListening(false);queueRefreshLater();scheduleListenPrefetch()}
 }catch(e){
  if(token!==engine.load)return;
  const wasListen=isListenSession(),title=virtual.track?.title||'';
  audio?.close();audio=null;engine.hold=false;engine.failedKey=variant.key;engine.failedAt=Date.now();
  releaseEngineVolume();refreshEngineState();
  const reason=explainAudio(e);
  reportPlayback(uri,variant,reason);
  if(wasListen&&virtual.uri===uri){
   // Ошибка чтения одного файла не должна возвращать предыдущий трек Spotify.
   virtual.deferred=true;engine.uri=null;engine.key='';
   virtualPause()
  }else if(virtual.active&&virtual.uri===uri){
   const resume=virtual.restore,previous=virtual.nativeUri;
   leaveVirtualSession();
   if(resume&&previous&&nativePaused()&&nativeState()?.item?.uri===previous)nativeResume()
  }
  warn(wasListen?'Не удалось включить «'+title+'». '+reason:'Не удалось включить замену. '+reason);
  diag((wasListen?'Прослушивание':'Замена')+' не загружена '+variant.kind+' '+reason);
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
 ensurePlayerOrigin();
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
 const nativeShuffle=api.setShuffle?.bind(api),nativeRepeat=api.setRepeat?.bind(api);
 if(nativeShuffle)api.setShuffle=async(on,...args)=>{
  if(!isListenSession())return nativeShuffle(on,...args);
  setListenShuffle(on)
 };
 if(nativeRepeat)api.setRepeat=async(mode,...args)=>{
  if(!isListenSession())return nativeRepeat(mode,...args);
  if([0,1,2].includes(mode)){virtual.repeat=mode;saveListening();refreshEngineState();syncMixControls()}
 };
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
   // Spotify Desktop записывает каждое событие update в состояние PlayerAPI.
   // Поэтому даже сохранённый до перехвата getState() может вернуть карточку
   // замены. Держим исходное событие отдельно от отправленного интерфейсу.
   const readState=engine.nativeGetState;
   let native=engine.real||readState?.(),displayed=null;
   if(readState)engine.nativeGetState=()=>{
    // getState() Spotify может вернуть наше же событие для панели. В обычном
    // режиме настоящую паузу/позицию хранит api._state; в виртуальной сессии
    // базовое состояние уже сохранено в virtual.base.
    if(virtual.active)return virtual.base;
    const state=api._state||readState();
    if(state&&state===displayed)return native;
    native=state;return native
   };
   engine.publishState=state=>{
    displayed=state;
    return emit('update',state)
   };
   events.emit=(type,data)=>{
    if(type==='queue_update'&&syntheticQueueEmit===0){
     if(virtual.active&&virtual.mode==='listen'){emitVirtualQueue();return}
     engine.nativeQueue=data;
     return emit(type,data)
    }
    if(type==='update'){
     native=data;
     if(!data?.item)return engine.publishState(data);
     if(virtual.active){
      // При холодном запуске сохранённая карточка иногда появляется раньше
      // первого состояния Spotify. Запоминаем фоновую запись только на паузе.
      if(virtual.deferred&&!virtual.nativeUri&&data.isPaused&&data.item.uri!==virtual.uri){
       virtual.nativeUri=data.item.uri;virtual.base=data
      }
      const switched=(data.item.uri!==virtual.nativeUri&&data.item.uri!==virtual.uri)||
       (data.isPaused===false&&data.item.uri!==virtual.uri);
      if(!switched&&data.isPaused&&data.item.uri===virtual.nativeUri)virtual.base={...data};
      if(!switched){engine.real=virtualState();return engine.publishState(rewriteState(engine.real))}
      leaveVirtualSession(true);
     }
     if(data!==engine.real){
      const restarted=audio&&data.item.uri===engine.real?.item?.uri&&data.positionAsOfTimestamp<1500&&nativePos(engine.real)>3000&&Date.now()-engine.nativeSeekAt>2000;
      if(restarted){engine.hold=false;audio.currentTime=0}
      engine.real=data;
     }
     return engine.publishState(rewriteState(data))
    }
    return emit(type,data);
   };
  }
 }catch{}
 if(engine.nativeGetState)api.getState=()=>virtual.active?virtualState():engine.nativeGetState();
 if(engine.nativePause)api.pause=async(...args)=>virtual.active?virtualPause():engine.nativePause(...args);
 if(engine.nativeResume)api.resume=async(...args)=>virtual.active?virtualResume():engine.nativeResume(...args);
 if(engine.nativePlay)api.play=async(...args)=>{
  if(resumeState.pending)clearListening();
  leaveVirtualSession();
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
  if(virtual.active)return advanceVirtual(-1);
  if(!audio)return engine.nativePrev(...args);
  if(audio.currentTime>3)return engineSeek(0);
  engine.nativeSeekAt=Date.now();if(engine.nativeSeekTo)await engine.nativeSeekTo(0);
  return engine.nativePrev(...args);
 };
 engine.ready=true;
 restoreListening();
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
 syncNativeListenUi();
 if(virtual.active&&!isLocalOutput()){
  leaveVirtualSession();
  warn('Прослушивание замен идёт только на этом компьютере. Выбери его в меню устройств Spotify.');
  return
 }
 if(engine.bypass)return;
 if(resumeState.pending&&!virtual.active&&engine.nativeGetState?.()?.isPaused)return;
 if(isListenSession()){
  if(virtual.waitUntil&&virtual.waitUntil<=Date.now())cancelReplacementWait();
  if(virtual.deferred)return;
  if(!virtual.paused&&audio&&Date.now()-resumeState.lastWrite>=3000)saveListening(false)
 }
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
  if(!virtual.active&&engine.nativeSeekTo&&dur&&nativePos(state)>dur-5000&&Date.now()-engine.nativeSeekAt>2000){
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
 if(action==='listenVersions'||action==='listenNow'){
  listenPanelMode=action==='listenVersions'?'versions':'now';panelMenu='';renderPanel();return
 }
 if(action==='listenLike')return toggleReplacementLike();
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
 if(action==='cancelWait'){cancelReplacementWait();return}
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
    openFiles=null;variant=preferredPanelVariant(selectedRow());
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
 if(action.startsWith('pick:')||action.startsWith('details:')){
  const uri=action.slice(action.indexOf(':')+1);
  const current=currentListenEntry();
  stopPreview(true);openFiles=null;
  if(action.startsWith('pick:')&&current?.source==='replacements'&&(!virtual.paused||virtual.waitUntil>Date.now())&&
     current.uri!==uri&&known.has(uri)&&!known.get(uri).blocked){
   return playReplacements(uri)
  }
  selected=uri;variant=preferredPanelVariant(selectedRow());detail=true;showRoom(true);return;
 }
 if(action==='list'){stopPreview(true);detail=false;room.classList.add('list-only');showRoom(true);return}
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
let popupSequence=0;
const trackMenuMeta=new Map();
async function spotifyMenuMeta(uri){
 if(trackMenuMeta.has(uri))return trackMenuMeta.get(uri);
 const empty={artists:[],albumUri:undefined};
 let meta=empty;
 try{
  const gql=S.GraphQL;
  if(gql?.Request&&gql.Definitions?.getTrack){
   const result=await Promise.race([gql.Request(gql.Definitions.getTrack,{uri}),sleep(700).then(()=>null)]);
   const track=result?.data?.trackUnion;
   if(track?.uri===uri){
    const artists=[...(track.firstArtist?.items||[]),...(track.otherArtists?.items||[])]
     .map(a=>({type:'artist',uri:a?.uri,name:a?.profile?.name||a?.name||''}))
     .filter(a=>/^spotify:artist:[A-Za-z0-9]{22}$/.test(a.uri||''));
    meta={artists,albumUri:track.albumOfTrack?.uri}
   }
  }
 }catch(e){diag('Данные для меню '+e.name)}
 if(!meta.artists.length){
  try{
   const data=await Promise.race([S.CosmosAsync.get('https://api.spotify.com/v1/tracks/'+uri.split(':')[2]),sleep(350)]);
   if(data?.uri===uri)meta={artists:Array.isArray(data.artists)?data.artists:[],albumUri:data.album?.uri}
  }catch{}
 }
 // Не кэшируем пустой ответ: при следующем открытии меню данные могут загрузиться.
 if(meta.artists.length||meta.albumUri)trackMenuMeta.set(uri,meta);
 return meta
}
function dismissTrackMenu(){
 popupSequence++;
 $('#rpl-actions')?.remove()
}
async function openTrackMenu(id,button){
 dismissTrackMenu();
 const key=popupSequence,row=valid(id)?known.get(id):null;
 const t=row||mix.rows.find(t=>t.id===id);
 if(!t)return;
 const box=button.getBoundingClientRect(),x=box.right,y=box.bottom;
 const actions=row?[['Все версии',()=>handleReplacementAction('details:'+id)]]:
  [[mix.hidden.has(id)?'Вернуть в подборку':'Скрыть из рекомендаций',()=>mixAction('hide',id)],
   ['Почему этот трек',()=>mixAction('why',id)]];
 let uri=row?.uri||linkedUri(t);
 if(!uri)try{uri=await findSpotifyUri(t)}catch(e){diag('Поиск для меню '+e.name)}
 if(key!==popupSequence||!button.isConnected)return;
 const fallback=()=>{
  if(key!==popupSequence||$('#rpl-actions'))return;
  const panel=document.createElement('div');panel.id='rpl-actions';panel.className='rpl';
  panel.setAttribute('role','menu');
  const items=[...actions];
  if(uri){
   diag('Меню трека · резервные действия');
   items.unshift(['Открыть в Spotify',()=>S.Platform.History.push('/track/'+uri.split(':')[2])],
    ['Добавить в очередь',()=>S.addToQueue([{uri}])],
    ['Скопировать ссылку',()=>navigator.clipboard.writeText('https://open.spotify.com/track/'+uri.split(':')[2])])
  }else items.push(['Найти в Spotify',()=>S.Platform.History.push('/search/'+encodeURIComponent(t.artist+' '+t.title))]);
  for(const [label,run] of items){
   const el=document.createElement('button');el.textContent=label;el.setAttribute('role','menuitem');
   el.onclick=()=>{dismissTrackMenu();Promise.resolve().then(run).catch(()=>warn('Действие недоступно'))};
   panel.append(el)
  }
  document.body.append(panel);
  panel.style.left=Math.max(6,x-panel.offsetWidth)+'px';
  panel.style.top=Math.max(6,Math.min(y,innerHeight-panel.offsetHeight-8))+'px';
 panel.firstChild.focus()
 };
 if(!uri)return fallback();
 const request={uri,key,x,y,actions,fallback,trace:s=>diag('Меню трека · '+s),closed:()=>setTimeout(()=>{
  refreshLikes();
  const entry=currentListenEntry();
  if(entry?.source==='replacements'){
   replacementLikes.delete(entry.uri);
   if(isListenSession()&&virtual.source==='replacements')renderPanel()
  }
 },400)};
 const meta=await spotifyMenuMeta(uri);
 request.artists=meta.artists;request.albumUri=meta.albumUri;
 if(key!==popupSequence||!button.isConnected)return;
 if(document.dispatchEvent(new CustomEvent('rpl-track-popup',{detail:request,cancelable:true})))fallback();

}
document.addEventListener('pointerdown',e=>{if(!e.target?.closest?.('#rpl-actions'))dismissTrackMenu()},true);
document.addEventListener('contextmenu',e=>{
 const row=e.target?.closest?.('#rpl-room [data-mix-id],#rpl-room [data-entry]');
 if(!row)return;
 e.preventDefault();e.stopPropagation();
 openTrackMenu(row.dataset.mixId||row.dataset.entry,row.querySelector('[data-rpl^="trackMenu:"]'))
},true);
function handleUiClick(event){
 const el=event.target?.closest?.('[data-rpl]');
 if(panelMenu&&!event.target?.closest?.('.version-popup')&&!['panelVersions','panelActions'].includes(el?.dataset.rpl)){
  panelMenu='';$('.version-overlay',room)?.remove()
 }
 if(!el)return;
 event.preventDefault();event.stopPropagation();
 if(el.dataset.rpl.startsWith('trackMenu:'))return openTrackMenu(el.dataset.rpl.slice(10),el);
 getAudioContext().resume().catch(()=>{});
 handleReplacementAction(el.dataset.rpl).catch(e=>{
  diag('Ошибка действия '+e.name);warn('Не удалось выполнить действие. Проверь запуск SpotifyModRepair.');
 });
}
function lyricsPlusAvailable(){
 const apps=S?.Config?.custom_apps;
 return Array.isArray(apps)?apps.includes('lyrics-plus'):String(apps||'').split('|').includes('lyrics-plus')
}
const lyricsPath=()=>S?.Platform?.History?.location?.pathname==='/lyrics-plus';
function syncNativeScreens(){
 if(room.isConnected)position();
 else syncOutsidePanel()
}
function openLyricsPlus(){
 lyricsOpenTimer=0;
 if(!inPlayerReview())return;
 const history=S.Platform.History;
 try{
  if(!lyricsPath()){
   lyricsReturnPath=history.location.pathname;
   history.push('/lyrics-plus')
  }
  queueRefreshLater()
 }catch(e){diag('Текст Lyrics Plus '+e.name);warn('Не удалось открыть текст песни.')}
}
// Для рекомендаций и прослушивания замен штатная кнопка «Текст» открывает Lyrics Plus,
// если он установлен: его страница умеет искать текст по нашим метаданным.
function handleVirtualLyrics(event){
 if(bypassLyricsClick)return;
 const button=event.target?.closest?.('[data-testid="lyrics-button"]');
 if(!button||!inPlayerReview()||!lyricsPlusAvailable())return;
 event.preventDefault();event.stopImmediatePropagation();
 if(lyricsOpenTimer){clearTimeout(lyricsOpenTimer);lyricsOpenTimer=0}
 if(lyricsPath()&&lyricsReturnPath){
  const history=S.Platform.History;
  if(typeof history.goBack==='function')history.goBack();
  else history.push(lyricsReturnPath);
  lyricsReturnPath=''
  return
 }
 // Если поверх открыт нативный текст/экран «Сейчас играет», сначала закрываем его
 // штатной кнопкой, иначе страница Lyrics Plus останется под ним.
 let nativeOpen=false;
 try{nativeOpen=button.getAttribute('aria-pressed')==='true'&&S.Platform.History.location.pathname!=='/lyrics-plus'}catch{}
 if(!nativeOpen){openLyricsPlus();return}
 bypassLyricsClick=true;
 try{button.click()}finally{bypassLyricsClick=false}
 lyricsOpenTimer=setTimeout(openLyricsPlus,160)
}
// Штатная панель берёт название и обложку трека из каталога Spotify. У рекомендаций
// нет такого URI, поэтому дописываем метаданные поверх пустого места панели и
// возвращаем штатной кнопке «Текст» доступность: искать будет Lyrics Plus.
function syncNativeListenUi(){
 const listening=inPlayerReview(),plus=lyricsPlusAvailable();
 const lyrics=$('[data-testid="lyrics-button"]');
 if(lyrics){
 if(listening&&plus){
   if(!lyrics.dataset.rplForced){
    lyrics.dataset.rplForced='1';
    lyrics.dataset.rplWasDisabled=lyrics.disabled?'1':'0';
    lyrics.dataset.rplLabel=lyrics.getAttribute('aria-label')||'';
    lyrics.dataset.rplTitle=lyrics.title||'';
    lyrics.dataset.rplAriaDisabled=lyrics.getAttribute('aria-disabled')||'';
   }
   if(lyrics.disabled){lyrics.disabled=false;lyrics.removeAttribute('disabled')}
   lyrics.setAttribute('aria-disabled','false');
   lyrics.setAttribute('aria-label','Текст в Lyrics Plus');lyrics.title='Текст в Lyrics Plus';
   lyrics.classList.add('rpl-lyrics-ready');
  }else if(lyrics.dataset.rplForced){
   const disabled=lyrics.dataset.rplWasDisabled==='1';
   lyrics.disabled=disabled;
   if(disabled)lyrics.setAttribute('disabled','');else lyrics.removeAttribute('disabled');
   if(lyrics.dataset.rplLabel)lyrics.setAttribute('aria-label',lyrics.dataset.rplLabel);else lyrics.removeAttribute('aria-label');
   if(lyrics.dataset.rplTitle)lyrics.title=lyrics.dataset.rplTitle;else lyrics.removeAttribute('title');
   if(lyrics.dataset.rplAriaDisabled)lyrics.setAttribute('aria-disabled',lyrics.dataset.rplAriaDisabled);else lyrics.removeAttribute('aria-disabled');
   lyrics.classList.remove('rpl-lyrics-ready');
   for(const key of ['rplForced','rplWasDisabled','rplLabel','rplTitle','rplAriaDisabled'])delete lyrics.dataset[key]
  }
 }
 const synthetic=isListenSession()&&virtual.source==='mix';
 document.body.classList.toggle('rpl-native-synthetic',synthetic);
 if(!synthetic){
  $('#rpl-native-meta')?.remove();$('#rpl-native-art')?.remove();return
 }
 const entry=currentListenEntry();if(!entry)return;
 const host=$('.main-nowPlayingWidget-trackInfo');
 if(host){
  let meta=$('#rpl-native-meta',host);
  if(!meta){
   meta=document.createElement('div');meta.id='rpl-native-meta';
   meta.innerHTML='<b></b><span></span>';host.append(meta)
  }
  const title=$('b',meta),artist=$('span',meta);
  const nextTitle=entry.track.title||'',nextArtist=entry.track.artist||'';
  if(title.textContent!==nextTitle)title.textContent=nextTitle;
  if(artist.textContent!==nextArtist)artist.textContent=nextArtist
 }
 const cover=$('.main-nowPlayingWidget-coverArt .cover-art');
 if(cover){
  let art=$('#rpl-native-art',cover);
  if(!art){
   art=document.createElement('div');art.id='rpl-native-art';
   art.innerHTML='<span aria-hidden="true"></span><img alt="" draggable="false">';cover.append(art)
  }
  const image=$('img',art),letter=$('span',art),src=entry.track.img||'';
  if(src){if(image.getAttribute('src')!==src)image.src=src;image.hidden=false;letter.hidden=true}
  else{image.hidden=true;letter.hidden=false;letter.textContent=(entry.track.artist||entry.track.title||'?').trim().slice(0,1).toUpperCase()}
 }
}
// Штатная панель очереди при открытии читает нативный снимок. После открытия
// возвращаем ей актуальный снимок виртуального прослушивания.
function refreshQueueDrawer(){
 if(!isListenSession())return;
 for(const delay of [0,120,400])setTimeout(()=>{if(isListenSession())emitVirtualQueue()},delay)
}
function handleQueueButton(event){
 const cinema=event.target?.closest?.('[data-testid="now-playing-view-cinema-button"]');
 const button=event.target?.closest?.('[data-testid="control-button-queue"]');
 if(!button&&!cinema)return;
 for(const delay of [0,150,360])setTimeout(syncNativeScreens,delay);
 if(button?.getAttribute('aria-pressed')==='false'&&isListenSession())refreshQueueDrawer()
}
// Штатная кнопка shuffle в нижней панели привязана к контексту Spotify и не
// проходит через PlayerAPI.setShuffle. Для виртуальной очереди перехватываем её
// так же, как кнопки открытой очереди, и сохраняем текущий трек на месте.
function nativeBarShuffleButton(target){
 const button=target?.closest?.('button');
 if(!button?.closest?.('[data-testid="now-playing-bar"]'))return null;
 const group=button.closest('.player-controls__left');
 if(!group||button.parentElement!==group)return null;
 return button.nextElementSibling?.matches?.('[data-testid="control-button-skip-back"]')?button:null
}
function handleVirtualShuffle(event){
 if(!isListenSession()||!nativeBarShuffleButton(event.target))return;
 event.preventDefault();event.stopImmediatePropagation();
 setListenShuffle(!virtual.originalOrder)
}
// Кнопки внутри открытой штатной очереди относятся к нативной очереди Spotify.
// Перехватываем выбор записи и очистку, чтобы они управляли виртуальной сессией.
function handleVirtualQueueClick(event){
 if(!isListenSession())return;
 const button=event.target?.closest?.('button,[role="button"]');
 if(!button)return;
 const panel=button.closest('aside');
 if(!panel||panel.closest('#rpl-room,#rpl-dock'))return;
 if(/^(Очистить очередь|Clear queue)$/i.test((button.innerText||'').trim())){
  event.preventDefault();event.stopImmediatePropagation();
  virtual.queue=virtual.queue.slice(0,virtual.index+1);
  if(virtual.originalOrder){
   const retained=new Set(virtual.queue);
   virtual.originalOrder=virtual.originalOrder.filter(uri=>retained.has(uri))
  }
  saveListening();emitVirtualQueue();syncMixControls();scheduleListenPrefetch();return
 }
 const label=button.getAttribute('aria-label')||'';
 const match=label.match(/^Включить трек «(.+)» исполнителя\s*(.*)$/)||label.match(/^Play (.+) by (.+)$/i);
 if(!match&&button.getAttribute('data-testid')!=='play-button')return;
 const trackRow=button.closest(ROW_SELECTOR);
 const rowId=trackRow&&rowUri(trackRow,button);
 let index=rowId?virtual.queue.indexOf(rowId):-1;
 if(index<0&&match){
  const title=normKey(match[1]),artist=normKey(match[2]);
  // В очереди могут быть одноимённые издания. Приоритет у следующих записей.
  for(let i=virtual.index+1;i<=virtual.queue.length;i++){
   const pos=i===virtual.queue.length?virtual.index:i;
   const entry=virtual.entries?.get(virtual.queue[pos]);
   if(!entry||normKey(entry.track.title)!==title)continue;
   if(artist&&normKey(entry.track.artist)!==artist)continue;
   index=pos;break
  }
 }
 if(index<0)return;
 if(!canQueueEntry(virtual.entries?.get(virtual.queue[index])))return;
 event.preventDefault();event.stopImmediatePropagation();
 if(index===virtual.index){
  if(virtual.paused||virtual.ended)virtualResume();
  return
 }
 const entry=virtual.entries.get(virtual.queue[index]);
 const follow=listenFollows();
 startVirtual(entry.track,{mode:'listen',source:virtual.source,entries:virtual.entries,
  queue:virtual.queue,index,view:virtual.view}).then(ok=>{
  if(ok&&follow)followListenCurrent(entry)
 })
}
// Мини-плеер Spotify — отдельное Document PiP-окно. Его заголовок и исполнитель
// уже приходят из нашего PlayerAPI, а обложку и фон он берёт из нативного трека.
// Для синтетических рекомендаций подменяем только изображение.
function hookMiniPlayer(){
 const pip=window.documentPictureInPicture;
 if(!pip||pip.__rplMiniHook||typeof pip.requestWindow!=='function')return;
 const request=pip.requestWindow.bind(pip);
 try{
  if(pip.window)watchMiniPlayer(pip.window);
  pip.requestWindow=async(...args)=>{
   const win=await request(...args);
   watchMiniPlayer(win);return win
  };
  pip.__rplMiniHook=true
 }catch(e){diag('Мини-плеер '+e.name)}
}
function watchMiniPlayer(win){
 if(!win)return;
 let applied='',interval=0;
 const tick=()=>{
  if(win.closed){clearInterval(interval);return}
  let doc;try{doc=win.document}catch{return}
  const art=isListenSession()&&virtual.source==='mix'&&virtual.track?.img||'';
  const root=doc.querySelector('[style*="--background-image-url"]');
  const img=doc.querySelector('.main-image-image')||doc.querySelector('img');
  if(art){
   if(img){
    if(img.dataset.rplOriginalSrc===undefined)img.dataset.rplOriginalSrc=img.getAttribute('src')||'';
    if(img.getAttribute('src')!==art)img.src=art
   }
   if(root){
    if(root.dataset.rplOriginalBg===undefined)root.dataset.rplOriginalBg=root.style.getPropertyValue('--background-image-url');
    if(!root.style.getPropertyValue('--background-image-url').includes(art)){
     root.style.setProperty('--background-image-url','url("'+art.replace(/"/g,'%22')+'")')
    }
   }
   applied=art;return
  }
  if(!applied)return;
  if(img?.dataset.rplOriginalSrc!==undefined){
   if((img.getAttribute('src')||'')===applied||img.src===applied)img.src=img.dataset.rplOriginalSrc;
   delete img.dataset.rplOriginalSrc
  }
  if(root&&root.dataset.rplOriginalBg!==undefined){
   if(root.style.getPropertyValue('--background-image-url').includes(applied)){
    root.style.setProperty('--background-image-url',root.dataset.rplOriginalBg)
   }
   delete root.dataset.rplOriginalBg
  }
  applied=''
 };
 tick();
 interval=win.setInterval(tick,200);
 win.addEventListener?.('pagehide',()=>{clearInterval(interval)}, {once:true})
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
 document.addEventListener('rpl-mount',e=>mountPage(e.detail));
 document.addEventListener('rpl-unmount',e=>unmountPage(e.detail));
 getAudioContext();
 hookMiniPlayer();
 document.addEventListener('click',handleVirtualLyrics,true);
 document.addEventListener('click',handleQueueButton,true);
 document.addEventListener('click',handleVirtualShuffle,true);
 document.addEventListener('click',handleVirtualQueueClick,true);
 document.addEventListener('click',handleUiClick,true);
 document.addEventListener('click',handleDirectPlay,true);
 document.addEventListener('dblclick',handleDirectPlay,true);
 let decorateAt=0;
 document.addEventListener('pointerover',event=>{
  if(!event.target?.closest?.(ROW_SELECTOR))return;
  const now=Date.now();if(now-decorateAt<120)return;decorateAt=now;decorate();
 },true);
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&room.isConnected&&!room.hidden){
   if($('#rpl-actions')){dismissTrackMenu();return}
   if(document.querySelector('[data-rpl-trigger]'))return;
   if(mix.menu){closeMixMenu();return}
   if(mix.active&&event.target?.matches?.('.mix-query')){
    event.preventDefault();event.stopPropagation();
    event.target.blur();mix.query='';drawMix();return
   }
   if(mix.why){mixAction('now');return}
   if(panelMenu){panelMenu='';renderPanel();return}
   stopPreview(true);closeRoom()
  }
 },true);
 document.addEventListener('fullscreenchange',syncNativeScreens);
 document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden'){saveListening(false);stopPreview(true)}
 });
 window.addEventListener('pagehide',()=>saveListening(false));
 window.addEventListener('beforeunload',()=>{
  saveListening(false);resumeState.closing=true;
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
 const page=document.getElementById('rpl-page');if(page)mountPage(page);
 mountFlag();mountSide();update(true);status();
 registerMenu();
 setInterval(status,4000);
 setInterval(()=>{if(mix.active||currentMixTrack())refreshLikes()},30000);
 setInterval(()=>{
  if(!S)return;
  mountSide();mountFlag();update(true);if(!menu)registerMenu();
  syncNativeScreens();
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
   mix:isListenSession()?{id:virtual.source==='mix'?(virtual.track?.mixId??virtual.track?.id):virtual.uri,
    source:virtual.source,paused:virtual.paused,loaded:!!audio,queue:virtual.queue.length,index:virtual.index,
    position:virtualPositionMs()}:null,
    prefetch:prefetch?{uri:prefetch.uri,key:prefetch.key,bytes:prefetch.raw.byteLength}:null,prefetchBusy,
    listenPrefetch:listenPrefetch?{uri:listenPrefetch.uri,key:listenPrefetch.variantKey,
     ready:!!(listenPrefetch.raw||listenPrefetch.buffer),decoded:!!listenPrefetch.buffer,
     busy:!!listenPrefetch.promise}:null,
    virtual:{active:virtual.active,playing:!!audio&&!audio.paused,paused:virtual.paused,ended:virtual.ended,
     uri:virtual.uri,position:virtualPositionMs(),duration:virtualDurationMs(),queue:virtual.queue.length,index:virtual.index},
    job:job?{id:job.id,kind:job.kind,uid:job.uid,variant:job.variant||''}:null
   }
  }
 }});
}catch{}
startup();
})();
