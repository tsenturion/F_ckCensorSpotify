// Изолированные проверки обработчиков расширения. Сеть и аудиоустройства не используются.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'replacements.js'),'utf8');
const uri=n=>'spotify:track:'+n.repeat(22);
const track={uri:uri('A'),title:'Трек',artist:'Исполнитель',ms:180000,playable:true,mark:160000,
 variants:[{kind:'local',key:'one',id:'file:1',ms:125000,source:'Файл'}],status:'compare'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
async function until(check,message='условие не выполнилось'){
 for(let i=0;i<80;i++){if(check())return;await flush()}
 assert.fail(message)
}

function fixture(options={}){
 const calls=[],timers=[],intervals=[],notifications=[],menus=[],opened=[],pushes=[],audioSources=[];
 let timerSeq=0;
 const readAudio=options.readAudio||(()=>new ArrayBuffer(180000));
 const classesFor=value=>new Set(String(value||'').split(/\s+/).filter(Boolean));
 function element(tag='div',className=''){
  const classes=classesFor(className),attributes={};
  const el={
   tagName:String(tag).toUpperCase(),nodeType:1,isConnected:false,parentNode:null,parentElement:null,
   children:[],dataset:{},style:{setProperty(k,v){this[k]=v},removeProperty(k){delete this[k]}},
   classList:{add(...c){c.forEach(x=>{if(x)classes.add(x)})},remove(...c){c.forEach(x=>classes.delete(x))},
    toggle(c,force){const on=force===undefined?!classes.has(c):!!force;if(on)classes.add(c);else classes.delete(c);return on},
    contains(c){return classes.has(c)}},
   get className(){return [...classes].join(' ')},set className(v){classes.clear();classesFor(v).forEach(x=>classes.add(x))},
   setAttribute(k,v){attributes[k]=String(v);if(k==='class')el.className=v;else if(k==='disabled')el.disabled=true;else if(k==='hidden')el.hidden=true;else el[k]=String(v)},
   getAttribute(k){return k==='class'?el.className:Object.hasOwn(attributes,k)?attributes[k]:null},
   removeAttribute(k){delete attributes[k];if(k==='disabled')el.disabled=false;if(k==='hidden')el.hidden=false;if(k==='class')el.className=''},
   hasAttribute(k){return Object.hasOwn(attributes,k)},
   append(child){if(!child)return;child.parentNode=el;child.parentElement=el;child.isConnected=el.isConnected;el.children.push(child)},
   prepend(child){if(!child)return;child.parentNode=el;child.parentElement=el;child.isConnected=el.isConnected;el.children.unshift(child)},
   after(){},before(){},remove(){if(el.parentNode)el.parentNode.children=el.parentNode.children.filter(c=>c!==el);el.parentNode=null;el.parentElement=null;el.isConnected=false},
   closest(){return null},matches(){return false},
   querySelector:selector=>getNode(selector),querySelectorAll:()=>[],
   getBoundingClientRect:()=>({x:0,y:0,left:0,top:0,width:800,height:600,right:800,bottom:600}),
   scrollIntoView(){},focus(){},blur(){},setSelectionRange(){},click(){},
   clientWidth:800,clientHeight:600,offsetWidth:1,offsetHeight:1,innerText:'',textContent:'',innerHTML:'',outerHTML:''
  };
  return el;
 }
 const nodes=new Map();
 function getNode(selector){if(!nodes.has(selector))nodes.set(selector,element());return nodes.get(selector)}
 const body=element('body');body.isConnected=true;
 const document={head:element('head'),body,createElement:tag=>element(tag),querySelector:getNode,querySelectorAll:()=>[],
  addEventListener(){},removeEventListener(){},activeElement:body,visibilityState:'visible',title:''};
 const audioCtx={
  currentTime:0,destination:{},sources:audioSources,
  async resume(){},async decodeAudioData(raw){return {duration:Math.max(1,raw.byteLength)/1000}},
  createGain(){const g={value:0,setValueAtTime(v){this.value=v},linearRampToValueAtTime(v){this.value=v},
   cancelScheduledValues(){},setTargetAtTime(v){this.value=v}};
   return {gain:g,connect:dest=>dest,disconnect(){}}},
  createBufferSource(){const source={connect:dest=>dest,start(){},stop(){}};audioSources.push(source);return source}
 };
 const player={item:{uri:track.uri,name:'Трек',duration:{milliseconds:180000},
   artists:[{name:'Исполнитель'}],metadata:{title:'Трек',artist_name:'Исполнитель'},album:{name:'',images:[]}},
  duration:180000,isPaused:true,positionAsOfTimestamp:97000,timestamp:Date.now(),nextItems:[]};
 const eventListeners=new Map();
 const events={
  addListener(type,fn){const list=eventListeners.get(type)||[];list.push(fn);eventListeners.set(type,list);return fn},
  on(type,fn){return this.addListener(type,fn)},
  removeListener(type,fn){const list=eventListeners.get(type)||[];eventListeners.set(type,list.filter(x=>x!==fn))},
  emit(type,data){for(const fn of [...(eventListeners.get(type)||[])])fn({type,data})}
 };
 const nativeItem=(target)=>({...player.item,uri:target||player.item.uri,
  name:target===uri('B')?'Другой трек':'Трек',metadata:{...(player.item.metadata||{}),title:target===uri('B')?'Другой трек':'Трек'}});
 // Как в Spotify Desktop, getState возвращает последнее событие update,
 // в том числе отправленное расширением для отрисовки нижней панели.
 let displayed=player;
 events.addListener('update',({data})=>{displayed=data});
 const api={
  getState:()=>displayed,
  getEvents:()=>events,
  async pause(){
   if(player.isPaused||options.ignorePause){calls.push(['pauseSkipped']);return}
   const at=player.positionAsOfTimestamp+(player.isPaused?0:Math.max(0,Date.now()-player.timestamp));
   player.positionAsOfTimestamp=at;player.isPaused=true;player.timestamp=Date.now();calls.push(['pause']);
   events.emit('update',player)
  },
  async resume(){player.isPaused=false;player.timestamp=Date.now();calls.push(['resume']);events.emit('update',player)},
  async play(data={}){
   const target=data?.uri;calls.push(['play',target||'']);
   if(options.ignorePlay)return;
   player.item=nativeItem(target);player.duration=180000;player.isPaused=false;player.positionAsOfTimestamp=0;player.timestamp=Date.now();
   events.emit('update',player)
  },
  async seekTo(ms){player.positionAsOfTimestamp=Number(ms)||0;player.timestamp=Date.now();calls.push(['seek',player.positionAsOfTimestamp]);events.emit('update',player)},
  async seekBy(ms){player.positionAsOfTimestamp+=Number(ms)||0;player.timestamp=Date.now();calls.push(['seekBy',Number(ms)||0]);events.emit('update',player)},
  async setRepeat(mode){calls.push(['nativeRepeat',mode])},
  async setShuffle(on){calls.push(['nativeShuffle',on])},
  async skipToNext(){calls.push(['nativeSkipNext'])},
  async skipToPrevious(){calls.push(['nativeSkipPrevious'])}
 };
 const pb={__volume:1,_muteHelper:{onVolumeChange(){}},emitVolume(){},
  async setVolume(v){pb.__volume=v;calls.push(['setVolume',v])},async raiseVolume(){pb.__volume=Math.min(1,pb.__volume+.0625)},
  async lowerVolume(){pb.__volume=Math.max(0,pb.__volume-.0625)}};
 const Player={origin:api,data:{get item(){return api.getState().item}},addEventListener(){},removeEventListener(){},
  getProgress:()=>player.positionAsOfTimestamp,getDuration:()=>player.duration,getVolume:()=>pb.__volume,next(){}};
 Object.defineProperty(Player,'data',{get(){return api.getState()}});
 const history={location:{pathname:'/index.html',state:null},
  push(value){pushes.push(value);history.location.pathname=value;return value}};
 class Item{constructor(name,click,visible){Object.assign(this,{name,click,visible})}register(){menus.push(this)}}
 const S={Platform:{PlayerAPI:api,PlaybackAPI:pb,ConnectAPI:{state:{activeDevice:{isLocal:true}}},History:history},
  Player,ContextMenu:{Item,SubMenu:Item},Queue:{nextTracks:[]},Config:{custom_apps:['lyrics-plus']},
  showNotification:message=>notifications.push(message)};
 function later(fn,delay){
  const id=++timerSeq,entry=[fn,delay,id,false];timers.push(entry);
  if(delay<=50||delay===100){try{fn()}catch{}}
  return id
 }
 function laterCancel(id){const entry=timers.find(x=>x[2]===id);if(entry)entry[3]=true}
 function every(fn,delay){intervals.push({fn,delay});return intervals.length}
 async function fakeFetch(url,opts={}){
  const op=String(url).split('/').pop();let body={};try{body=JSON.parse(opts.body||'{}')}catch{}
  calls.push([op,body]);
  if(op==='mixAudio'||op==='listenAudio'||op==='audio'){
   const raw=await readAudio(body,op);
   return {ok:true,arrayBuffer:async()=>raw}
  }
  if(op==='lookup')return {ok:true,json:async()=>({record:null})};
  const data=op==='recommendations'&&options.rows?{rows:options.rows,total:options.rows.length,version:10,
    examples:{},catalogSource:'s3',available:options.rows.map(t=>t.id),saved:[],hidden:[]}:
   op==='mark'?{version:2,rows:[{...track,marked:true,uri:body.uri,mark:body.ms}]}:
   op==='approve'?{version:3,rows:[{...track,uri:body.uri,title:body.track.title,artist:body.track.artist,
    marked:true,status:'approved',chosen:'file:full',approved:body.id,bookmark:body.id,
    variants:[{...track.variants[0],key:'local:full#1',id:'file:full'},{kind:'reference',key:body.id,id:body.id,
     source:'SoundCloud',full:true,ms:12000}]}]}:
   op==='refresh'?{wait:18}:op==='mixCovers'?{}:{same:true};
  return {ok:true,json:async()=>data}
 }
 const localStorage={values:options.storage||new Map(),getItem(k){return this.values.has(k)?this.values.get(k):null},
  setItem(k,v){this.values.set(k,String(v))},removeItem(k){this.values.delete(k)}};
 const window={Spicetify:S,addEventListener(){},removeEventListener(){},document,innerWidth:1250,innerHeight:900,
  localStorage,getComputedStyle:()=>({display:'block',flexDirection:'column'}),
  __player:player,__testAudioContext:audioCtx,__testEvents:events,__testNodes:nodes};
 const context={window,document,AbortSignal,URL,setTimeout:later,clearTimeout:laterCancel,setInterval:every,clearInterval(){},
  fetch:fakeFetch,localStorage,getComputedStyle:window.getComputedStyle,innerWidth:1250,innerHeight:900,opened,
  ResizeObserver:class{observe(){} disconnect(){}},
  navigator:{clipboard:{writeText:async()=>{}}},console};
 const setup=[
  'S=window.Spicetify;offline=false;audioContext=window.__testAudioContext;',
  'openRoom=uri=>opened.push(uri);',
  'window.tests={click:handleReplacementAction,preview:togglePreview,update,registerMenu,sync,renderPanel,restoreListening,toast,',
  'mountPage,unmountPage,syncNativeScreens,navigatePage,mixRange,mixTotalTime,refreshLikes,',
 'progress:()=>S.Player.getProgress(),onExit(){saveListening(false);resumeState.closing=true;stopMix()},',
  'nativeState:()=>engine.nativeGetState?.(),',
  'replacementChoice,reportPlayback,orderedFiles,mixTracks,shuffleMix,mixPlaylist,recommendationEntry,replacementEntry,',
  'updateMixQueue,room,engineTick,syncMixControls,mountFlag,mountSide,showRoom,closeRoom,drawMix,playMix,startListen,',
  'startVirtual,advanceVirtual,finishVirtual,leaveVirtualSession,virtualPause,virtualResume,virtualSeek,emitVirtualQueue,',
 'refreshQueueDrawer,handleVirtualLyrics,handleQueueButton,handleVirtualShuffle,handleVirtualQueueClick,syncNativeListenUi,hookMiniPlayer,',
  'playFullReplacement,togglePreview,reportPlayback,handleReplacementAction,setVariant:i=>{variant=i},setSelected(v){selected=v},',
  'setRow(t){selected=t.uri;known.set(t.uri,t)},getJob:()=>job,row:()=>selectedRow(),',
  'showList(rows,scope="all",query=""){mix.active=false;room.hidden=false;room.isConnected=true;state.rows=rows;',
  'known=new Map(rows.map(t=>[t.uri,t]));tab=scope;filter=query;selected="";showRoom(false)},',
  'setQueue(rows){mix.rows=rows;mix.available=new Set(rows.map(t=>t.id))},',
  'queue(){return mixPlaylist().map(t=>recommendationEntry(t))},',
 'get virtual(){return virtual},get audio(){return audio},get engine(){return engine},get mix(){return mix},',
 'get listenPrefetch(){return listenPrefetch},',
  'get flag(){return flag},get player(){return window.__player},get events(){return window.__testEvents},',
  'get api(){return S.Platform.PlayerAPI},get pb(){return S.Platform.PlaybackAPI},get ctx(){return audioContext},',
  'get history(){return S.Platform.History},get state(){return state},get nodes(){return window.__testNodes},',
  'setTime(ms){audioContext.currentTime=ms},endAudio(){if(audio)audio.onended?.()}};'
 ].join('\n');
 const code=source.replace('__CSS__',"''").replace('startup();',setup+'\ninitEngine();');
 vm.runInNewContext(code,context);
 Object.assign(context.window.tests,{calls,timers,intervals,notifications,menus,opened,pushes,audioSources,window,document});
 return context.window.tests
}

function queueClick(label='',text=''){
 const panel={closest:selector=>selector==='#rpl-room'?null:null};
 const button={innerText:text,getAttribute:key=>key==='aria-label'?label:null};
 button.closest=selector=>selector==='button,[role="button"]'?button:selector==='aside'?panel:null;
 return {target:button,preventDefault(){},stopImmediatePropagation(){}}
}

test('Окно списка не пропускает строки при скачке на последнюю страницу и обратно',()=>{
 const {mixRange,mixTotalTime}=fixture();
 assert.equal(mixTotalTime([{ms:176432}]),' • 2 мин. 56 сек.');
 assert.equal(mixTotalTime([{ms:1000},{ms:3605500}]),' • 1 ч. 0 мин.');
 assert.equal(mixTotalTime([{ms:176432},{ms:0}]),'');
 for(const total of [0,1,29,30,31,144,6152]){
  for(const index of [0,30,71,143,3000,total-1,2,0]){
   const first=Math.max(0,Math.min(index,total-1));
   const {start,end}=mixRange(total,56*first,750);
   assert.ok(start>=0&&start<=first);
   assert.ok(end>=Math.min(first+14,total)&&end<=total);
   assert.ok(end-start<=144)
  }
 }
});

test('Лайк связывает ремикс с настоящим треком Spotify и проверяет изменение',async()=>{
 const x=fixture(),saved=new Set(),writes=[];
 x.mix.active=true;x.setQueue([{id:'42',title:'Песня (Летний Remix)',artist:'Артист',ms:123000}]);
 const s=x.window.Spicetify;
 s.Platform.LibraryAPI={
  contains:async(...ids)=>ids.map(id=>saved.has(id)),
  add:async({uris})=>{writes.push(...uris);uris.forEach(id=>saved.add(id))},
  remove:async({uris})=>{writes.push(...uris);uris.forEach(id=>saved.delete(id))}
 };
 let searches=0;
 const item=(name,id)=>({item:{data:{name,uri:uri(id),artists:{items:[{profile:{name:'Артист'}}]}}}});
 s.GraphQL={Definitions:{searchTracks:{}},Request:async()=>{
  searches++;return {data:{searchV2:{tracksV2:{items:[item('Песня','B'),item('Песня - Летний Remix','C')]}}}}
 }};
 await x.click('mix:save:42');
 assert.deepEqual(writes,[uri('C')]);assert.ok(x.mix.saved.has('42'));
 x.mix.saved.clear();await x.refreshLikes();assert.ok(x.mix.saved.has('42'));
 await x.click('mix:save:42');
 assert.equal(searches,1);assert.equal(x.mix.saved.size,0);
 assert.deepEqual(writes,[uri('C'),uri('C')]);assert.ok(!x.calls.some(([op])=>op==='mixSave'))
});

test('Лайк при неоднозначном поиске ничего не меняет',async()=>{
 const x=fixture(),s=x.window.Spicetify;
 x.mix.active=true;x.setQueue([{id:'42',title:'Песня',artist:'Артист'}]);
 let calls=0;
 s.CosmosAsync={get:async()=>({tracks:{items:['A','B'].map(id=>({uri:uri(id),name:'Песня',artists:[{name:'Артист'}]}))}})};
 s.Platform.LibraryAPI={contains:async()=>{calls++;return [false]}};
 await x.click('mix:save:42');
 assert.equal(calls,0);assert.equal(x.mix.saved.size,0);
 assert.match(x.notifications.at(-1),/однозначно/)
});

test('Свой файл ставит совпадения первыми, затем сортирует по свежести',()=>{
 const x=fixture();
 const row={title:'Ёлка',artist:'Автор, Другой'};
 const list=[
  {artist:'Не он',title:'Другое',name:'01.mp3',recent:5},
  {artist:'Автор',title:'Другое',name:'02.mp3',recent:4},
  {artist:'Другой',title:'Ёлка',name:'03.mp3',recent:1},
  {artist:'Автор',title:'Ёлка',name:'04.mp3',recent:3},
  {artist:'',title:'',name:'альбом/Автор — Ёлка.mp3',recent:2},
  {artist:'Не он',title:'Другое',name:'06.mp3',recent:8}];
 assert.deepEqual(x.orderedFiles(row,list).map(f=>f.recent),[3,1,2,4,8,5]);
});

test('Рекомендации сортируются, получают стабильные URI и фильтруются по дате',()=>{
 const x=fixture(),m=x.mix,now=Math.floor(Date.now()/1000);
 m.rows=[{id:'1',artist:'А',title:'Я',n:3,common:0,added:now-3600},
         {id:'2',artist:'Б',title:'Б',n:1,common:1,added:now-2*86400},
         {id:'3',artist:'В',title:'А',n:0,common:0,added:now-40*86400}];
 const ids=()=>x.mixTracks().map(t=>t.id).join('');
 for(const [order,result] of Object.entries({frequency:'123',artist:'123',title:'321',newcomers:'321',duets:'213',added:'123'})){
  m.order=order;assert.equal(ids(),result)
 }
 m.order='frequency';
 x.shuffleMix();const shuffled=ids();assert.equal(ids(),shuffled);
 assert.equal(Array.from(shuffled).sort().join(''),'123');x.shuffleMix();
 m.saved.add('3');m.hidden.add('3');m.scope='saved';assert.equal(ids(),'3');
 m.scope='all';assert.equal(ids(),'12');
 m.saved.clear();m.hidden.clear();
 m.date='day';assert.equal(ids(),'1');m.date='week';assert.equal(ids(),'12');m.date='month';assert.equal(ids(),'12');
 m.date='all';m.available.add('2');const queue=x.mixPlaylist();assert.equal(queue.length,1);
 assert.equal(queue[0].id,'2');
 assert.match(queue[0].uri,/^spotify:track:[A-Za-z0-9]{22}$/);
 assert.equal(queue[0].uri,x.mixPlaylist()[0].uri);
 assert.equal(x.calls.length,0);
});

test('Рекомендация играет через нативный PlayerAPI, а старый Spotify остаётся на паузе',async()=>{
 const x=fixture();x.player.isPaused=false;
 x.mix.active=true;
 x.setQueue([{id:'2',artist:'Автор',title:'Запись 2',ms:30000,n:1,common:0,added:0}]);
 await x.click('mix:start');
 await until(()=>!!x.audio,'аудио не загрузилось');
 assert.equal(x.virtual.active,true);assert.equal(x.virtual.mode,'listen');assert.equal(x.virtual.source,'mix');
 assert.equal(x.player.isPaused,true);
 assert.equal(x.api.getState().item.name,'Запись 2');
 assert.match(x.api.getState().item.uri,/^spotify:track:[A-Za-z0-9]{22}$/);
 assert.deepEqual(x.calls.filter(([op])=>op==='mixAudio').map(c=>c[1].id),['2']);
 assert.equal(x.calls.some(([op])=>['play','resume','seek'].includes(op)),false);
 assert.equal(x.virtual.track.id,'2');
});

test('Штатные пауза, продолжение, перемотка и «Далее» управляют виртуальной сессией',async()=>{
 const x=fixture();
 x.mix.active=true;
 x.setQueue([{id:'2',artist:'Автор',title:'Запись 2',ms:180000,n:1,common:0,added:0}]);
 await x.click('mix:start');await until(()=>!!x.audio,'аудио не загрузилось');
 x.player.isPaused=true;x.setTime(5);
 await x.api.pause();
 assert.equal(x.virtual.paused,true);assert.equal(x.audio.paused,true);
 const paused=x.api.getState();assert.equal(paused.isPaused,true);assert.equal(Math.round(paused.positionAsOfTimestamp),5000);
 await x.api.resume();
 assert.equal(x.virtual.paused,false);assert.equal(x.audio.paused,false);
 await x.api.seekTo(60000);
 assert.equal(Math.round(x.api.getState().positionAsOfTimestamp),60000);
 assert.equal(Math.round(x.audio.currentTime*1000),60000);
 await x.api.skipToNext();
 assert.equal(x.virtual.ended,true);assert.equal(x.virtual.paused,true);
 assert.equal(x.api.getState().isPaused,true);
});

test('Замены слушают очередь и заранее готовят следующую версию',async()=>{
 const x=fixture();
 const row={...track,chosen:'file:1',status:'done'},second={...row,uri:uri('B'),title:'Трек 2',chosen:'file:2',variants:[{...track.variants[0],id:'file:2',key:'two'}]};
 x.showList([row,second]);
 await x.click('listen');await until(()=>!!x.audio,'аудио не загрузилось');
 assert.equal(x.virtual.source,'replacements');assert.equal(x.virtual.queue.length,2);
 assert.equal(x.virtual.track.uri,row.uri);
 await until(()=>x.listenPrefetch?.uri===second.uri&&!!x.listenPrefetch.raw,'следующая версия не предзагружена');
 assert.deepEqual(x.calls.filter(([op])=>op==='listenAudio').map(c=>c[1].uri),[row.uri,second.uri]);
 assert.equal(x.calls.some(([op])=>['audio','mixAudio'].includes(op)),false);
 x.room.isConnected=true;x.syncMixControls();
 assert.equal(x.nodes.get('.listen-start')['aria-label'],'Пауза');
 await x.api.skipToNext();await until(()=>!!x.audio&&x.virtual.index===1,'следующая замена не загрузилась');
 assert.deepEqual(x.calls.filter(([op])=>op==='listenAudio').map(c=>c[1].uri),[row.uri,second.uri]);
 assert.equal(x.state.rows.find(t=>t.uri===row.uri).chosen,'file:1');
 assert.equal(x.row().uri,second.uri);
});

function replacementRows(){
 const catalog={kind:'fcensor',id:'fcensor:2',key:'fcensor:2',version:'8',catalog:'s3',source:'F_ckCensor',stored:false};
 return [{...track,title:'2003',status:'warn',record:{id:'1'}},
  {...track,title:'2 сердечка',uri:uri('B'),status:'warn',record:{id:'2'},variants:[catalog],auto:catalog.id},
  {...track,title:'Допинг',uri:uri('C'),status:'warn',record:{id:'3'},variants:[{...track.variants[0],id:'file:3',key:'three'}]}]
}

test('Смена записи не запрашивает паузу у собственной карточки при пустой базе Spotify',async()=>{
 const x=fixture({ignorePause:true}),rows=replacementRows();
 x.player.item=null;
 x.events.on('update',({data})=>{x.api._state=data});
 x.showList(rows);await x.click('listen');await until(()=>!!x.audio);
 await x.api.skipToNext();
 assert.equal(x.virtual.uri,rows[1].uri,x.toast.textContent);
 x.mix.active=true;x.setQueue([{id:'42',title:'Тест',artist:'Автор',ms:150000}]);
 await x.click('mix:start');assert.equal(x.virtual.source,'mix');
 assert.equal(x.calls.filter(([op])=>op.startsWith('pause')).length,0)
});

test('Смена записи при изменении сохранённого объекта Spotify не блокирует очередь',async()=>{
 const x=fixture({ignorePause:true});x.mix.active=true;
 x.setQueue(['41','42','43'].map(id=>({id,title:'Запись '+id,artist:'Автор',ms:150000})));
 await x.click('mix:start');await until(()=>!!x.audio);
 x.player.isPaused=false;
 await x.api.skipToNext();
 assert.equal(x.virtual.index,1,x.toast.textContent);
 await until(()=>!!x.audio);x.endAudio();await until(()=>x.virtual.index===2);
 assert.equal(x.calls.filter(([op])=>op.startsWith('pause')).length,0)
});

test('Фоновая пауза Spotify останавливает автоматическую замену и не блокирует «Замены»',async()=>{
 const x=fixture(),rows=replacementRows(),nativeRow={...track,chosen:'file:1',status:'done'};
 x.api._state=x.player;
 x.sync({version:1,rows:[nativeRow],localReady:true});
 await x.restoreListening();
 await x.api.resume();
 x.engineTick();
 await until(()=>!!x.audio&&!x.audio.paused,'автоматическая замена не запустилась');
 // Spotify Desktop обновляет внутреннее _state, но getState может вернуть
 // последнее событие для панели; пауза пришла не через наш обработчик.
 const paused={...x.player,isPaused:true,positionAsOfTimestamp:1234,timestamp:Date.now()};
 x.api._state=paused;
 assert.equal(x.nativeState().isPaused,true,'нативная пауза не видна движку');
 assert.equal(x.api.getState().isPaused,true);
 x.engineTick();
 await until(()=>x.audio.paused,'звук автоматической замены не встал на паузу');
 x.showList(rows,'warn');
 await x.click('listen');
 await until(()=>x.virtual.active&&x.virtual.source==='replacements'&&!!x.audio&&!x.audio.paused,
  'виртуальная очередь не запустилась после фоновой паузы');
 assert.equal(x.virtual.paused,false);
});

test('Очередь замен играет запись из S3 из предзагрузки без ожидания',async()=>{
 const x=fixture(),rows=replacementRows(),s3=rows[1].variants[0];
 x.showList(rows,'warn');await x.click('listen');await until(()=>!!x.audio&&!x.audio.paused);
 await until(()=>x.listenPrefetch?.uri===rows[1].uri&&!!x.listenPrefetch.raw,'запись S3 не предзагружена');
 assert.ok(x.listenPrefetch.buffer,'следующая запись не декодирована заранее');
 const requested=()=>x.calls.filter(([op,body])=>op==='listenAudio'&&body.uri===rows[1].uri);
 assert.equal(requested().length,1);
 assert.equal(requested()[0][1].id,s3.id);assert.equal(requested()[0][1].version,s3.version);
 await x.click('listen:'+rows[1].uri);
 await until(()=>x.virtual.index===1&&x.virtual.uri===rows[1].uri&&!!x.audio&&!x.audio.paused,
  'запись из S3 не заиграла');
 assert.equal(x.virtual.deferred,false);assert.equal(x.virtual.waitUntil,0);assert.equal(x.virtual.paused,false);
 assert.equal(x.notifications.length,0);
 assert.equal(requested().length,1,'предзагруженная запись запрошена повторно');
 assert.equal(x.calls.some(([op])=>['audio','mixAudio','select','approve','playback'].includes(op)),false);
 await until(()=>x.listenPrefetch?.uri===rows[2].uri,'следующая за S3-записью не готовится');
});

test('Очередь замен ждёт строку без файла и подхватывает локальную запись',async()=>{
 const x=fixture(),rows=replacementRows();
 const missing={...rows[1],title:'Пропажа',variants:[],auto:''};
 const list=[rows[0],missing,rows[2]],seen=[];
 x.events.on('queue_update',({data})=>seen.push(data));
 x.showList(list,'warn');await x.click('listen');await until(()=>!!x.audio);
 assert.deepEqual([...seen.at(-1).queued].map(t=>t.name),['Пропажа','Допинг']);
 await x.api.skipToNext();
 assert.equal(x.virtual.index,1);assert.equal(x.row().title,'Пропажа');
 assert.equal(x.api.getState().item.name,'Пропажа');assert.equal(x.virtual.paused,true);
 assert.equal(x.audio,null);assert.equal(x.virtual.deferred,true);assert.equal(seen.at(-1).queued[0].name,'Допинг');
 const local={...track.variants[0],id:'file:9',key:'nine'};
 x.sync({version:2,rows:[rows[0],{...missing,variants:[local],auto:local.id},rows[2]]});
 await until(()=>!!x.audio&&!x.audio.paused);
 assert.equal(x.virtual.uri,rows[1].uri);assert.equal(x.virtual.deferred,false);
 assert.equal(x.calls.filter(([op])=>op==='listenAudio').at(-1)[1].id,local.id);
 assert.equal(x.calls.some(([op])=>['audio','mixAudio','select','approve'].includes(op)),false);
 x.endAudio();await until(()=>x.virtual.index===2&&!!x.audio);
 assert.equal(x.virtual.track.title,'Допинг')
});

test('Очередь из правой карточки учитывает фильтр и продолжает запись из S3',async()=>{
 const x=fixture(),rows=replacementRows();
 x.showList([rows[0],{...track,uri:uri('D'),status:'pending'},...rows.slice(1)],'warn');
 await x.click('panelPlay');await until(()=>!!x.audio);
 assert.deepEqual([...x.virtual.queue],rows.map(t=>t.uri));
 await until(()=>x.listenPrefetch?.uri===rows[1].uri&&!!x.listenPrefetch.raw,'S3-запись не предзагружена');
 x.endAudio();
 await until(()=>x.virtual.index===1&&x.virtual.uri===rows[1].uri&&!!x.audio&&!x.audio.paused,
  'следующая запись не заиграла');
 assert.equal(x.virtual.paused,false);assert.equal(x.virtual.track.title,'2 сердечка');
 assert.equal(x.calls.filter(([op,body])=>op==='listenAudio'&&body.uri===rows[1].uri).length,1);
 await until(()=>x.listenPrefetch?.uri===rows[2].uri,'третья запись не готовится');
 await x.api.skipToNext();await until(()=>x.virtual.index===2&&x.virtual.uri===rows[2].uri&&!!x.audio);
 assert.equal(x.calls.filter(([op,body])=>op==='listenAudio'&&body.uri===rows[2].uri).length,1)
});

test('Ожидание файла не включает музыку само после паузы, истечения минуты или перезапуска',async()=>{
 for(const action of ['pause','timeout','restore']){
  const storage=new Map(),rows=replacementRows();
  const missing={...rows[1],title:'Пропажа',variants:[],auto:''};
  const list=[rows[0],missing,rows[2]];
  let x=fixture({storage});x.showList(list,'warn');
  await x.click('listen');await until(()=>!!x.audio);
  await x.api.skipToNext();
  assert.equal(x.virtual.index,1);assert.equal(x.virtual.deferred,true);
  if(action==='pause')await x.api.pause();
  if(action==='timeout')x.virtual.waitUntil=Date.now()-1;
  if(action==='restore'){
   x.onExit();x=fixture({storage});
   x.sync({version:1,rows:list,localReady:true});await x.restoreListening()
  }
  const local={...track.variants[0],id:'file:9',key:'nine'};
  const ready={...missing,variants:[local],auto:local.id};
  x.sync({version:2,rows:[rows[0],ready,rows[2]]});await flush();
  assert.equal(x.virtual.index,1);assert.equal(x.virtual.paused,true);assert.equal(x.audio,null);
  await x.api.resume();await until(()=>!!x.audio&&!x.audio.paused);
  assert.equal(x.virtual.uri,ready.uri)
 }
});

test('Очередь оставляет строку без версий и позволяет отменить ожидание из карточки',async()=>{
 const x=fixture(),rows=replacementRows();
 x.showList([rows[0],{...rows[1],record:null,variants:[],auto:''},rows[2]]);
 await x.click('listen');await until(()=>!!x.audio);
 await x.api.skipToNext();
 assert.equal(x.virtual.uri,rows[1].uri);assert.equal(x.audio,null);
 assert.match(x.nodes.get('aside').innerHTML,/Отменить ожидание/);
 await x.click('cancelWait');
 x.sync({version:2,rows:[rows[0],{...rows[1],variants:track.variants},rows[2]]});
 await flush();assert.equal(x.virtual.paused,true);assert.equal(x.audio,null);
 await x.api.skipToNext();await until(()=>x.virtual.uri===rows[2].uri&&!!x.audio);
 assert.equal(x.row().uri,rows[2].uri)
});

test('Очередь сохраняет текущую строку при ошибке чтения файла, повторная попытка работает',async()=>{
 let fail=true;
 const x=fixture({readAudio:async()=>{if(fail)throw Error('Файл недоступен');return new ArrayBuffer(16)}});
 x.player.isPaused=false;x.showList(replacementRows());
 await x.click('listen');await until(()=>x.virtual.deferred);
 assert.equal(x.virtual.track.title,'2003');assert.equal(x.virtual.paused,true);assert.equal(x.player.isPaused,true);
 fail=false;await x.api.resume();await until(()=>!!x.audio&&!x.audio.paused);
 assert.equal(x.virtual.index,0);assert.equal(x.player.isPaused,true)
});

test('Старая сокращённая очередь восстанавливается по вкладке, явная очистка сохраняется',async()=>{
 const storage=new Map(),rows=replacementRows();
 const x=fixture({storage});x.showList([rows[0],rows[2]],'warn');await x.click('listen');await until(()=>!!x.audio);
 x.onExit();
 const key=[...storage.keys()].find(k=>k.startsWith('rplListeningV1:')&&!k.endsWith(':position'));
 const saved=JSON.parse(storage.get(key));
 delete saved.view.fullRows;storage.set(key,JSON.stringify(saved));
 const y=fixture({storage});y.sync({version:1,rows,localReady:true});await y.restoreListening();
 assert.deepEqual([...y.virtual.queue],rows.map(t=>t.uri));
 y.handleVirtualQueueClick(queueClick('','Очистить очередь'));y.onExit();
 const z=fixture({storage});z.sync({version:1,rows,localReady:true});await z.restoreListening();
 assert.deepEqual([...z.virtual.queue],[rows[0].uri])
});

test('Щелчок по другой замене меняет трек без повторной паузы Spotify',async()=>{
 const x=fixture();x.player.isPaused=false;
 const rows=['B','C','D'].map(id=>({...track,uri:uri(id),title:'Запись '+id,
  variants:[{...track.variants[0],id:'file:'+id,key:id}]}));
 x.showList(rows);
 for(const row of rows){
  await x.click('listen:'+row.uri);
  assert.equal(x.api.getState().item.uri,row.uri,x.toast.textContent);
  await until(()=>!!x.audio&&!x.audio.paused);
  assert.equal(x.player.isPaused,true);
 }
 assert.deepEqual(x.calls.filter(([op])=>op==='listenAudio').map(([,body])=>body.uri),rows.map(t=>t.uri));
 assert.deepEqual(x.calls.filter(([op])=>op.startsWith('pause')).map(([op])=>op),['pause']);
 assert.equal(x.toast.isConnected,false);
 x.leaveVirtualSession();
 assert.equal(x.api.getState().item.uri,track.uri);
 assert.equal(x.api.getState().isPaused,true)
});

test('Щелчок по строке во время прослушивания меняет замену, стрелка и просмотр на паузе открывают карточку',async()=>{
 const x=fixture(),second={...track,uri:uri('B'),variants:[{...track.variants[0],id:'file:2',key:'two'}]};
 x.showList([track,second]);
 await x.click('listen:'+track.uri);await until(()=>!!x.audio);
 await x.click('details:'+second.uri);
 assert.equal(x.row().uri,second.uri);assert.equal(x.virtual.uri,track.uri);
 await x.click('pick:'+second.uri);
 assert.equal(x.virtual.uri,second.uri);await until(()=>!!x.audio);
 assert.equal(x.audio.paused,false);
 await x.api.pause();await x.click('pick:'+track.uri);
 assert.equal(x.row().uri,track.uri);assert.equal(x.virtual.uri,second.uri);
 assert.equal(x.virtual.paused,true);
 assert.equal(x.calls.filter(([op])=>op.startsWith('pause')).length,0)
});

test('Настоящий отказ паузы Spotify не запускает вторую дорожку',async()=>{
 const x=fixture({ignorePause:true});x.player.isPaused=false;
 x.showList([track]);await x.click('listen');
 assert.equal(x.virtual.active,false);assert.equal(x.audio,null);
 assert.equal(x.calls.some(([op])=>op==='listenAudio'),false);
 assert.equal(x.toast.isConnected,true);
 assert.ok(x.calls.some(([op,body])=>op==='diagnostic'&&body.text.includes('Запуск отменён')))
});

test('Ошибка загрузки оставляет рекомендацию на паузе, повтор не запускает старую музыку',async()=>{
 let fail=true;
 const x=fixture({readAudio:async()=>{if(fail)throw Error('Ошибка чтения');return new ArrayBuffer(30000)}});
 x.player.isPaused=false;
 x.mix.active=true;
 x.setQueue([{id:'2',artist:'Автор',title:'Запись 2',ms:30000,n:1,common:0,added:0}]);
 await x.click('mix:start');
 await until(()=>x.notifications.length>0,'нет сообщения об ошибке');
 assert.ok(x.virtual.active&&x.virtual.paused&&x.virtual.deferred);
 assert.equal(x.player.isPaused,true);
 assert.ok(x.notifications.at(-1).includes('Ошибка чтения'));
 fail=false;await x.api.resume();await until(()=>!!x.audio&&!x.audio.paused);
 assert.equal(x.virtual.track.id,'2');
 await x.click('mix:stop');assert.equal(x.virtual.active,false);
 assert.equal(x.calls.some(([op])=>['play','resume'].includes(op)),false);
});

test('Очередь рекомендаций отдаётся в нативный снимок, а при выходе возвращается очередь Spotify',async()=>{
 const x=fixture();x.mix.active=true;
 x.setQueue([1,2,3].map(id=>({id:String(id),artist:'Автор',title:'Запись '+id,ms:30000,n:1,common:0,added:0})));
 const seen=[];x.events.on('queue_update',event=>seen.push(event.data));
 const nativeQueue={current:{uri:track.uri,name:'Трек'},queued:[{uri:uri('B')}],nextUp:[]};
 x.events.emit('queue_update',nativeQueue);
 await x.click('mix:start');await until(()=>!!x.audio,'аудио не загрузилось');
 const synthetic=seen.at(-1);
 assert.equal(synthetic.current.uri,x.virtual.uri);
 assert.match(synthetic.current.uri,/^spotify:track:[A-Za-z0-9]{22}$/);
 assert.equal(synthetic.current.metadata.has_lyrics,'true');
 assert.equal(synthetic.queued.length,2);
 assert.equal(synthetic.queued[0].metadata.title,'Запись 2');
 assert.equal(synthetic.queued[1].uri,x.virtual.queue[2]);
 x.events.emit('queue_update',{current:{uri:uri('B')},queued:[],nextUp:[]});
 assert.equal(seen.at(-1).current.uri,x.virtual.uri);
 x.leaveVirtualSession();
 assert.deepEqual(seen.at(-1),nativeQueue);
});

test('Выбор записи и очистка из штатной очереди управляют виртуальной очередью',async()=>{
 const x=fixture();x.mix.active=true;
 const rows=[1,2,3].map(id=>({id:String(id),artist:'Автор',title:'Запись '+id,ms:30000,n:1,common:0,added:0}));
 x.setQueue(rows);
 await x.click('mix:start');await until(()=>!!x.audio,'аудио не загрузилось');
 x.handleVirtualQueueClick(queueClick('Включить трек «Запись 3» исполнителя Автор'));
 await until(()=>x.virtual.index===2&&x.engine.uri===x.virtual.uri&&!!x.audio,'выбор из очереди не сработал');
 assert.equal(x.virtual.track.id,'3');assert.equal(x.mix.selected,'3');
 const seen=[];x.events.on('queue_update',event=>seen.push(event.data));
 x.handleVirtualQueueClick(queueClick('','Очистить очередь'));
 assert.equal(x.virtual.queue.length,x.virtual.index+1);
 assert.equal(seen.at(-1).queued.length,0);
});

test('Конец записи переходит к следующей доступной и останавливается в конце очереди',async()=>{
 const x=fixture();x.mix.active=true;
 x.setQueue([1,2,3].map(id=>({id:String(id),artist:'Автор',title:'Запись '+id,ms:30000,n:1,common:0,added:0})));
 x.mix.available.delete('2');
 await x.startListen(x.queue(),0);await until(()=>!!x.audio,'первое аудио не загрузилось');
 x.endAudio();
 await until(()=>x.virtual.index===1&&x.engine.uri===x.virtual.uri&&!!x.audio,'следующая доступная запись не загрузилась');
 assert.equal(x.virtual.track.id,'3');
 assert.deepEqual(x.calls.filter(([op])=>op==='mixAudio').map(c=>c[1].id),['1','3']);
 x.endAudio();
 await until(()=>x.virtual.ended===true,'очередь не остановилась в конце');
 assert.equal(x.virtual.paused,true);assert.equal(x.audio.paused,true);
});

test('Пауза до декодирования сохраняется после загрузки звука',async()=>{
 let release;
 const x=fixture({readAudio:body=>body.id==='1'
  ?new Promise(resolve=>{release=()=>resolve(new ArrayBuffer(180000))})
  :new ArrayBuffer(180000)});
 x.mix.active=true;x.setQueue([{id:'1',artist:'Автор',title:'Запись 1',ms:30000,n:1,common:0,added:0}]);
 await x.startListen(x.queue(),0);
 await until(()=>!!release,'запрос аудио не начался');
 await x.api.pause();assert.equal(x.virtual.paused,true);
 release();await until(()=>!!x.audio,'аудио не загрузилось');
 assert.equal(x.virtual.paused,true);assert.equal(x.audio.paused,true);
 await x.api.resume();assert.equal(x.virtual.paused,false);assert.equal(x.audio.paused,false);
});

test('Устаревшая загрузка не возвращает очередь на прежнюю запись',async()=>{
 let release;
 const x=fixture({readAudio:body=>body.id==='1'
  ?new Promise(resolve=>{release=()=>resolve(new ArrayBuffer(180000))})
  :new ArrayBuffer(180000)});
 x.mix.active=true;
 x.setQueue([1,2].map(id=>({id:String(id),artist:'Автор',title:'Запись '+id,ms:30000,n:1,common:0,added:0})));
 await x.startListen(x.queue(),0);
 await until(()=>!!release,'запрос аудио не начался');
 await x.api.skipToNext();
 await until(()=>x.virtual.index===1&&x.engine.uri===x.virtual.uri&&!!x.audio,'следующая запись не загрузилась');
 release();
 for(let i=0;i<10;i++)await flush();
 assert.equal(x.virtual.track.id,'2');assert.equal(x.engine.uri,x.virtual.uri);
 assert.equal(x.audio.duration,180);
});

test('Родной выбор другого трека закрывает виртуальную сессию',async()=>{
 const x=fixture();x.mix.active=true;
 x.setQueue([{id:'1',artist:'Автор',title:'Запись 1',ms:30000,n:1,common:0,added:0}]);
 await x.click('mix:start');await until(()=>!!x.audio,'аудио не загрузилось');
 await x.api.play({uri:uri('B')},{},{});
 assert.equal(x.virtual.active,false);assert.equal(x.audio,null);
 assert.equal(x.player.item.uri,uri('B'));
 assert.equal(x.player.isPaused,false);
});

test('Штатная громкость и mute управляют звуком виртуальной сессии',async()=>{
 const x=fixture();x.mix.active=true;
 x.setQueue([{id:'1',artist:'Автор',title:'Запись 1',ms:30000,n:1,common:0,added:0}]);
 await x.click('mix:start');await until(()=>!!x.audio,'аудио не загрузилось');
 assert.equal(x.engine.userVol,1);
 await x.pb.setVolume(0);
 assert.equal(x.engine.userVol,0);assert.equal(x.audio.level,0);
 await x.pb.setVolume(.5);
 assert.equal(x.engine.userVol,.5);assert.equal(x.audio.level,0.125);
});

test('Кнопка отметки скрыта во время прослушивания и возвращается после выхода',async()=>{
 const x=fixture();x.mountFlag();x.mix.active=true;
 x.setQueue([{id:'1',artist:'Автор',title:'Запись 1',ms:30000,n:1,common:0,added:0}]);
 await x.click('mix:start');await until(()=>!!x.audio,'аудио не загрузилось');
 assert.equal(x.flag.element.style.display,'none');
 x.leaveVirtualSession();x.update(true);
 assert.equal(x.flag.element.style.display,'grid');
});

test('Штатная кнопка текста открывает Lyrics Plus для виртуальной записи',async()=>{
 const x=fixture();x.mix.active=true;
 x.setQueue([{id:'1',artist:'Автор',title:'Запись 1',ms:30000,n:1,common:0,added:0}]);
 await x.click('mix:start');await until(()=>!!x.audio,'аудио не загрузилось');
 let prevented=false,clicks=0;
 const button={pressed:'false',getAttribute(key){return key==='aria-pressed'?this.pressed:null},
  click(){clicks++;this.pressed='false'}};
 const event={target:{closest:()=>button},preventDefault(){prevented=true},stopImmediatePropagation(){}};
 x.handleVirtualLyrics(event);
 assert.equal(prevented,true);assert.equal(x.history.location.pathname,'/lyrics-plus');
 x.history.location.pathname='/index.html';button.pressed='true';
 x.handleVirtualLyrics(event);assert.equal(clicks,1);
 const timer=x.timers.find(t=>t[1]===160);assert.ok(timer,'таймер открытия текста не запланирован');
 timer[0]();assert.equal(x.history.location.pathname,'/lyrics-plus');
});

test('Кнопка текста становится доступной в прослушивании и возвращает исходное состояние',async()=>{
 const x=fixture();x.syncNativeListenUi();
 const button=x.nodes.get('[data-testid="lyrics-button"]');
 button.disabled=true;button.setAttribute('aria-label','Похоже, у нас нет текста этой песни.');
 x.mix.active=true;
 x.setQueue([{id:'1',artist:'Автор',title:'Запись 1',ms:30000,n:1,common:0,added:0}]);
 await x.click('mix:start');await until(()=>!!x.audio,'аудио не загрузилось');
 assert.equal(button.disabled,false);
 assert.equal(button.getAttribute('aria-label'),'Текст в Lyrics Plus');
 x.leaveVirtualSession();
 assert.equal(button.disabled,true);
 assert.equal(button.getAttribute('aria-label'),'Похоже, у нас нет текста этой песни.');
});

test('Просмотр рекомендаций и замен не перезаписывает активную очередь',async()=>{
 const x=fixture();
 const row={...track},second={...row,uri:uri('B'),title:'Трек 2'};
 x.showList([row,second]);
 await x.click('listen');await until(()=>!!x.audio,'первая замена не загрузилась');
 const replacementQueue=x.virtual.queue.slice();
 x.setQueue([1,2].map(id=>({id:String(id),artist:'Автор',title:'Запись '+id,ms:30000,n:1,common:0,added:0})));
 x.mix.active=true;
 x.updateMixQueue();
 assert.equal(x.virtual.source,'replacements');assert.deepEqual(x.virtual.queue,replacementQueue);
 await x.click('mix:start');
 await until(()=>x.virtual.source==='mix'&&x.engine.uri===x.virtual.uri&&!!x.audio,'рекомендация не загрузилась');
 const mixQueue=x.virtual.queue.slice();
 x.showList([row]);
 assert.equal(x.virtual.source,'mix');assert.deepEqual(x.virtual.queue,mixQueue);
 await x.click('listen');
 await until(()=>x.virtual.source==='replacements'&&x.engine.uri===x.virtual.uri&&!!x.audio,'замены не загрузились');
 assert.equal(x.virtual.queue.length,1);
});

test('Следующая запись обновляет карточку рекомендации, но не сбрасывает ручной выбор',async()=>{
 const x=fixture();x.room.isConnected=true;x.mix.active=true;
 x.setQueue([1,2,3,4].map(id=>({id:String(id),artist:'Автор',title:'Запись '+id,ms:30000,n:1,common:0,added:0})));
 await x.click('mix:play:2');
 await until(()=>x.virtual.track?.id==='2'&&x.engine.uri===x.virtual.uri&&!!x.audio,'вторая запись не загрузилась');
 assert.equal(x.mix.selected,'2');
 await x.api.skipToNext();
 await until(()=>x.virtual.track?.id==='3'&&x.engine.uri===x.virtual.uri&&!!x.audio,'третья запись не загрузилась');
 assert.equal(x.mix.selected,'3');
 await x.click('mix:pick:1');assert.equal(x.mix.selected,'1');
 await x.api.skipToNext();
 await until(()=>x.virtual.track?.id==='4'&&x.engine.uri===x.virtual.uri&&!!x.audio,'четвёртая запись не загрузилась');
 assert.equal(x.mix.selected,'1');
});

test('Можно слушать другой вариант без подтверждения, несохранённый файл остаётся в очереди',async()=>{
 const x=fixture();
 const stored={kind:'fcensor',id:'fcensor:1',key:'stored-key',version:'8',ms:180000,source:'F_ckCensor',stored:true};
 const row={...track,chosen:'file:1',status:'done',variants:[track.variants[0],stored]};
 const second={...row,uri:uri('B'),title:'Без файла',chosen:'',variants:[{...stored,id:'fcensor:2',key:'stored-key-2',stored:false}]};
 x.showList([row,second]);
 await x.click('next');
 await x.click('listenFull');
 await until(()=>!!x.audio,'другой вариант не загрузился');
 const entry=[...x.virtual.entries.values()][0];
 assert.deepEqual([...x.virtual.queue],[row.uri,second.uri]);
 assert.equal(entry.variant.id,'fcensor:1');assert.equal(entry.variant.version,'8');
 assert.equal(x.state.rows.find(t=>t.uri===row.uri).chosen,'file:1');
 assert.equal(x.calls.some(([op])=>['select','playback','approve'].includes(op)),false);
});

test('Первое нажатие отметки фиксирует 1:37, после сохранения открывает замену',async()=>{
 const x=fixture();
 await Promise.all([x.click('flag'),x.click('flag')]);
 const marks=x.calls.filter(([op])=>op==='mark');
 assert.equal(marks.length,1);assert.equal(marks[0][1].ms,97000);assert.equal(marks[0][1].uri,track.uri);
 x.player.positionAsOfTimestamp=140000;
 await x.click('flag');
 assert.deepEqual(x.opened,[track.uri]);
 assert.equal(x.calls.filter(([op])=>op==='mark').length,1);
});

test('Отметка сохраняет исходный URI, даже если Spotify уже переключил трек',async()=>{
 const x=fixture();x.setRow({...track,status:'warn',record:{id:'1'}});
 const saving=x.click('mark');x.player.item.uri=uri('B');await saving;
 assert.deepEqual(x.opened,[track.uri]);
});

test('Меню регистрируется один раз и отличает другую запись от цензуры',async()=>{
 const x=fixture();x.registerMenu();x.registerMenu();
 assert.equal(x.menus.length,1);
 const menu=x.menus[0];
 assert.equal(menu.visible([track.uri]),true);
 assert.equal(menu.visible([track.uri,uri('B')]),false);
 await menu.click.find(i=>i.name==='Другая запись').click([track.uri]);
 assert.equal(x.calls.find(c=>c[0]==='mark')[1].wrong,true);
});

test('Тайм-аут переключения Spotify не затрагивает чужой трек',async()=>{
 const x=fixture({ignorePlay:true});x.player.item.uri=uri('B');
 await x.preview(track,'a');
 assert.equal(x.getJob(),null);
 assert.equal(x.calls.some(c=>['seek','pause','resume'].includes(c[0])),false);
});

test('Старый таймер не ставит на паузу другую песню',async()=>{
 const x=fixture();await x.preview(track,'a');
 assert.ok(x.calls.some(([op,n])=>op==='seek'&&n===154000));
 x.player.item.uri=uri('B');
 const timer=x.timers.find(t=>t[1]===12000);assert.ok(timer,'таймер превью не запланирован');
 timer[0]();
 assert.equal(x.calls.some(c=>c[0]==='pause'),false);
 assert.equal(x.getJob(),null);
});

test('Короткий вариант начинается на 1:53 и возвращает управление при ошибке',async()=>{
 const x=fixture({readAudio:async(body,op)=>{if(op==='audio')throw Error('Тестовый отказ');return new ArrayBuffer(180000)}});
 x.player.isPaused=false;x.player.timestamp=Date.now();
 await x.preview(track,'b');
 assert.equal(x.calls.find(c=>c[0]==='audio')[1].start,113000);
 assert.ok(x.calls.some(c=>c[0]==='resume'));
});

test('Ограничение повторной проверки объясняется пользователю',async()=>{
 const x=fixture();await x.click('refresh');assert.match(x.notifications[0],/18 с/);
});

test('Панель оставляет последнюю версию рядом со Spotify и не сбрасывает выбор при обновлении',async()=>{
 const x=fixture();
 const variants=Array.from({length:7},(_,i)=>({...track.variants[0],id:'file:'+i,key:'k'+i}));
 const row={...track,chosen:'file:0',variants};
 x.showList([row]);
 const html=()=>x.nodes.get('aside').innerHTML;
 await x.click('panelVersions');
 assert.equal((html().match(/class="version-choice/g)||[]).length,8);
 await x.click('version:6');
 assert.match(html(),/class="version-tab on" data-rpl="version:6"/);
 await x.click('version:-1');
 assert.match(html(),/class="version-tab on" data-rpl="version:-1"/);
 assert.match(html(),/data-rpl="version:6"/);assert.match(html(),/>\+5<\/button>/);
 await x.click('version:6');
 x.sync({version:10,rows:[{...row,variants:variants.slice().reverse()}]});
 assert.match(html(),/class="version-tab on" data-rpl="version:0"/);
 assert.equal(x.row().chosen,'file:0');
 await x.click('list');assert.ok(x.room.classList.contains('list-only'));
 await x.click('pick:'+row.uri);assert.ok(!x.room.classList.contains('list-only'));
 assert.match(html(),/class="version-tab on" data-rpl="version:6"/)
});

test('Панель переносит позицию между файлом и Spotify, сохраняет паузу и не подтверждает замену',async()=>{
 const x=fixture();
 x.showList([{...track,variants:[track.variants[0],{...track.variants[0],key:'two',id:'file:2'}]}]);
 await x.click('panelPlay');await until(()=>!!x.audio);
 assert.equal(Math.round(x.audio.currentTime),113);
 await x.click('panelBack10');
 assert.equal(Math.round(x.audio.currentTime),103);
 await x.click('version:-1');
 assert.equal(x.player.isPaused,false);assert.ok(Math.abs(x.player.positionAsOfTimestamp-103000)<1000);
 await x.click('panelNext10');
 await x.click('version:1');await until(()=>!!x.audio);
 assert.equal(Math.round(x.audio.currentTime),113);
 await x.click('panelPlay');
 assert.equal(x.virtual.paused,true);
 await x.click('version:0');
 assert.equal(x.player.isPaused,true);assert.ok(!x.audio);
 await x.click('panelPlay');await until(()=>!!x.audio);
 assert.equal(Math.round(x.audio.currentTime),113);
 assert.equal(x.calls.some(([op])=>['select','approve'].includes(op)),false);
});

test('Панель показывает версии, действия и предупреждение о разнице длительности',async()=>{
 const x=fixture();x.setRow({...track,record:{id:'1',unversioned:true},variants:[{...track.variants[0],review:true}]});
 x.renderPanel();const html=x.nodes.get('aside').innerHTML;
 for(const part of ['<span class="cut">Файл</span>','Все версии','Добавить свой файл','Разница в длительности','Найти ещё'])
  assert.ok(html.includes(part),part);
 await x.click('panelActions');const actions=x.nodes.get('aside').innerHTML;
 for(const part of ['Другая запись','Только Spotify','Отметить цензуру'])assert.ok(actions.includes(part),part);
 await x.click('panelDetails');const details=x.nodes.get('aside').innerHTML;
 assert.ok(details.includes('без номера версии'));
});

const reference={...track,uri:uri('D'),title:'Ссылка',status:'compare',chosen:'',marked:true,
 variants:[{kind:'reference',key:'ref',id:'https://music.yandex.ru/track/109739732',ms:0,
  source:'Яндекс Музыка',full:true}],bookmark:'https://music.yandex.ru/track/109739732'};
test('Карточка-ссылка предлагает скачать полный файл, но не превью',()=>{
 const x=fixture();x.setRow(reference);x.renderPanel();
 let html=x.nodes.get('aside').innerHTML;
 assert.ok(html.includes('Подходит · скачать'));
 assert.ok(html.includes('Открыть в браузере'));
 assert.ok(html.includes('превью не скачиваются'));
 assert.ok(!html.includes('data-rpl="preview:b"'));
 x.setRow({...reference,variants:[{...reference.variants[0],full:false,source:'Apple Music'}]});
 x.renderPanel();html=x.nodes.get('aside').innerHTML;
 assert.ok(!html.includes('Подходит · скачать'));
 assert.ok(html.includes('нет публичного полного файла'));
 assert.ok(!html.includes('data-rpl="preview:b"'));
});

test('Кнопка «Подходит» запускает загрузку полного файла',async()=>{
 const x=fixture();x.setRow(reference);
 await x.click('approve');
 const call=x.calls.find(([op])=>op==='approve');assert.ok(call,'Запрос approve');
 assert.equal(call[1].uri,reference.uri);assert.equal(call[1].id,reference.variants[0].id);
 assert.match(x.notifications[0],/Скачиваю полный файл/);
});

test('Успешная загрузка сохраняет статус «Подходит» и ссылку',async()=>{
 const x=fixture();x.setRow(reference);
 await x.click('approve');
 assert.equal(x.row().status,'approved');
 assert.equal(x.row().approved,reference.variants[0].id);
 assert.match(x.notifications.at(-1),/Подходит/);
 x.renderPanel();
 assert.ok(x.nodes.get('aside').innerHTML.includes('Сохранённая ссылка'));
 assert.ok(x.nodes.get('aside').innerHTML.includes('data-rpl="openBookmark"'));
});

test('Ссылка на источник остаётся после выбора полного файла',()=>{
 const x=fixture();
 const local={kind:'local',key:'local:full#1',id:'file:full',ms:120000,source:'Файл'};
 x.setRow({...reference,status:'done',chosen:'file:full',variants:[local,reference.variants[0]]});
 x.renderPanel();const html=x.nodes.get('aside').innerHTML;
 assert.ok(html.includes('Сохранённая ссылка'));
 assert.ok(html.includes('data-rpl="openBookmark"'));
 assert.ok(html.includes(reference.bookmark));
});

const database={kind:'fcensor',key:'fcensor:1',id:'fcensor:1',ms:180000,source:'F_ckCensor'};
test('Запись из базы звучит без явного выбора, прослушивание не меняет статус',()=>{
 const x=fixture();
 x.setRow({...track,status:'warn',chosen:'',auto:database.id,record:{id:'1'},variants:[database]});
 assert.equal(x.replacementChoice(track.uri).id,database.id);
 x.reportPlayback(track.uri,database);
 assert.equal(x.calls.filter(([op])=>op==='playback').length,0);
 assert.equal(x.row().status,'warn');assert.equal(x.row().chosen,'');
});

test('Ручной выбор остаётся важнее записи из базы',()=>{
 const x=fixture();
 x.setRow({...track,chosen:'file:1',auto:database.id,status:'done',variants:[track.variants[0],database]});
 assert.equal(x.replacementChoice(track.uri).id,'file:1');
});

test('Смена даты запускает отфильтрованную очередь даже с тем же первым треком',async()=>{
 const x=fixture();x.mix.active=true;
 const now=Math.floor(Date.now()/1000);
 x.setQueue([1,2,3].map(id=>({id:String(id),artist:'Автор',title:'Трек '+id,ms:60000,n:1,
  observed:id===1,added:[0,now-300,now-90000,0][id]})));
 await x.click('mix:start');
 assert.equal(x.virtual.queue.length,3);
 await x.click('mix:date:day');
 assert.equal(x.virtual.queue.length,3);
 await x.click('mix:start');
 assert.equal(x.virtual.queue.length,1);assert.equal(x.virtual.paused,false);
 x.mix.date='unknown';assert.equal(x.mixTracks()[0].id,'3');
 x.mix.date='observed';assert.equal(x.mixTracks()[0].id,'1');
});

test('Текст из замен открывается через историю Spotify и получает только данные текущей записи',async()=>{
 const x=fixture();
 x.player.item.metadata={isrc:'old','artist_name:2':'Чужой артист'};
 x.player.item.external_ids={isrc:'old'};
 x.showList([{...track,artist:'Первый, Второй'}]);
 await x.click('listen');
 const item=x.api.getState().item;
 assert.equal(item.metadata.artist_name,'Первый');
 assert.equal(item.metadata['artist_name:1'],'Второй');
 assert.equal(item.metadata['artist_name:2'],undefined);
 assert.equal(item.metadata.isrc||item.external_ids.isrc,undefined);
 const button={getAttribute:()=> 'false'};
 const event={target:{closest:()=>button},preventDefault(){},stopImmediatePropagation(){}};
 x.handleVirtualLyrics(event);
 assert.equal(x.history.location.pathname,'/lyrics-plus');
 x.syncNativeListenUi();
 x.handleVirtualLyrics(event);
 assert.equal(x.history.location.pathname,'/index.html');assert.equal(x.room.hidden,false);
 assert.equal(x.virtual.active,true)
});

test('Штатные переключатели повтора и перемешивания действуют только на текущую очередь',async()=>{
 const x=fixture();x.mix.active=true;
 x.setQueue([1,2,3].map(id=>({id:String(id),artist:'Автор',title:'Трек '+id,ms:30000,n:1})));
 await x.click('mix:start');
 const original=x.virtual.queue.slice();
 await x.api.setShuffle(true);
 assert.equal(x.api.getState().shuffle,true);assert.equal(x.virtual.queue[0],original[0]);
 await x.api.skipToNext();const current=x.virtual.uri;
 await x.api.setShuffle(false);
 assert.deepEqual(x.virtual.queue,original);assert.equal(x.virtual.index,original.indexOf(current));
 await x.api.setRepeat(1);
 for(let i=x.virtual.index;i<original.length;i++)await x.api.skipToNext();
 assert.equal(x.virtual.index,0);assert.equal(x.api.getState().repeat,1);
 assert.equal(x.calls.some(([op])=>op==='nativeRepeat'||op==='nativeShuffle'),false);
 x.leaveVirtualSession();
 await x.api.setShuffle(true);await x.api.setRepeat(2);
 assert.deepEqual(x.calls.slice(-2),[['nativeShuffle',true],['nativeRepeat',2]])
});

test('Штатная кнопка shuffle в нижней панели переключает виртуальную очередь',async()=>{
 const x=fixture();x.mix.active=true;
 x.setQueue([1,2,3].map(id=>({id:String(id),artist:'Автор',title:'Трек '+id,ms:30000,n:1})));
 await x.click('mix:start');
 const original=x.virtual.queue.slice();
 const group={};const bar={};const skip={matches:selector=>selector==='[data-testid="control-button-skip-back"]'};
 const button={parentElement:group,nextElementSibling:skip};
 button.closest=selector=>selector==='[data-testid="now-playing-bar"]'?bar:selector==='.player-controls__left'?group:selector==='button'?button:null;
 const target={closest:selector=>selector==='button'?button:null};
 let prevented=0,stopped=0;
 const event={target,preventDefault(){prevented++},stopImmediatePropagation(){stopped++}};
 x.handleVirtualShuffle(event);
 assert.equal(x.api.getState().shuffle,true);assert.equal(x.virtual.queue[0],original[0]);
 assert.equal(prevented,1);assert.equal(stopped,1);
 x.handleVirtualShuffle(event);
 assert.equal(x.api.getState().shuffle,false);assert.deepEqual(x.virtual.queue,original);
});

test('Перезапуск восстанавливает рекомендацию на паузе, очередь, караоке и позицию',async()=>{
 const storage=new Map(),rows=[1,2,3].map(id=>({id:String(id),artist:'Автор',title:'Трек '+id,ms:180000,n:1}));
 const x=fixture({storage});x.mix.active=true;x.setQueue(rows);
 await x.click('mix:play:2');await until(()=>!!x.audio);
 await x.api.seekTo(73500);await x.api.setRepeat(1);await x.api.setShuffle(true);
 assert.equal(x.progress(),73500);
 const queue=Array.from(x.virtual.queue);
 x.onExit();
 const y=fixture({storage,rows});
 y.sync({version:4,mixVersion:10,rows:[],localReady:true});
 await y.restoreListening();
 assert.equal(y.api.getState().item.name,'Трек 2');
 assert.equal(y.api.getState().isPaused,true);
 assert.equal(y.api.getState().repeat,1);assert.equal(y.api.getState().shuffle,true);
 assert.equal(y.progress(),73500);assert.deepEqual(Array.from(y.virtual.queue),queue);
 assert.equal(y.virtual.index,1);
 y.engineTick();
 assert.equal(y.calls.some(([op])=>['mixAudio','play','resume','pause'].includes(op)),false);
 await y.api.resume();await until(()=>!!y.audio);
 assert.equal(y.audio.currentTime,73.5);
 await y.api.skipToNext();await until(()=>!!y.audio);
 assert.equal(y.virtual.track.id,'3');
 await y.api.play({uri:uri('B')});
 const z=fixture({storage,rows});z.sync({version:4,mixVersion:10,rows:[]});
 await z.restoreListening();assert.equal(z.virtual.active,false);
});

test('Замена после перезапуска ждёт сканирования файлов и сверяет версию, даже если изменился ID',async()=>{
 const storage=new Map();
 const x=fixture({storage});x.showList([track]);await x.click('listen');await until(()=>!!x.audio);
 await x.api.seekTo(1250);await x.api.pause();x.onExit();
 const y=fixture({storage});
 y.sync({version:1,rows:[],localReady:false});await y.restoreListening();
 assert.equal(y.virtual.active,false);
 const local={...track.variants[0],id:'file:changed'};
 y.sync({version:2,rows:[{...track,variants:[local]}],localReady:true});await y.restoreListening();
 assert.equal(y.virtual.uri,track.uri);assert.equal(y.virtual.paused,true);
 assert.equal(y.progress(),1250);
 await y.api.resume();await until(()=>!!y.audio);
 assert.equal(y.calls.find(([op])=>op==='listenAudio')[1].id,local.id);
 assert.equal(y.audio.currentTime,1.25);
 y.onExit();
 const z=fixture({storage});
 z.sync({version:3,rows:[{...track,variants:[{...local,key:'другой файл'}]}],localReady:true});
 await z.restoreListening();assert.equal(z.virtual.active,false)
});

test('После перезапуска «Назад» учитывает позицию до загрузки аудио, а запуск Spotify отменяет восстановление',async()=>{
 const storage=new Map(),rows=[1,2].map(id=>({id:String(id),artist:'Автор',title:'Трек '+id,ms:180000,n:1}));
 const x=fixture({storage});x.mix.active=true;x.setQueue(rows);
 await x.click('mix:play:2');await until(()=>!!x.audio);
 await x.api.seekTo(50000);x.onExit();
 const y=fixture({storage,rows});
 y.sync({version:4,mixVersion:10,rows:[],localReady:true});
 await y.restoreListening();
 await y.api.skipToPrevious();
 assert.equal(y.progress(),0);assert.equal(y.virtual.index,1);
 assert.equal(y.calls.some(([op])=>op==='mixAudio'),false);
 y.player.isPaused=false;y.events.emit('update',y.player);
 assert.equal(y.virtual.active,false);
});

test('Мини-плеер обновляет обложку в уже открытом окне и возвращает прежнюю после выхода',async()=>{
 const x=fixture();x.mix.active=true;x.setQueue([{id:'7',artist:'Автор',title:'Трек',ms:180000}]);
 x.mix.covers.set('7',{cover:'cover/',ms:180000});
 const img={src:'old',dataset:{},getAttribute(){return this.src}};
 const root={dataset:{},style:{bg:'old',getPropertyValue(){return this.bg},setProperty(k,v){this.bg=v}}};
 let tick;
 const win={setInterval(fn){tick=fn},document:{querySelector:s=>s.includes('background')?root:img}};
 x.window.documentPictureInPicture={window:win,requestWindow:async()=>win};
 x.hookMiniPlayer();
 await x.click('mix:play:7');await until(()=>!!x.audio);tick();
 assert.equal(img.src,'cover/400x400');assert.match(root.style.bg,/400x400/);
 await x.api.play({uri:uri('B')});tick();
 assert.equal(img.src,'old');assert.equal(root.style.bg,'old');
});

test('Нативная очередь занимает правую колонку, список остаётся видимым',()=>{
 const x=fixture();x.showList([track]);
 let pressed='true';
 x.nodes.set('[data-testid="control-button-queue"]',{getAttribute:key=>key==='aria-pressed'?pressed:null});
 const button={getAttribute:()=> 'false'};
 x.handleQueueButton({target:{closest:selector=>selector==='[data-testid="control-button-queue"]'?button:null}});
 assert.ok(x.room.classList.contains('with-queue'));assert.equal(x.room.hidden,false);
 assert.ok(x.room.classList.contains('list'));
 pressed='false';x.syncNativeScreens();assert.ok(!x.room.classList.contains('with-queue'));
});

test('Страница замен живёт в Spotify, смена раздела не прерывает трек',async()=>{
 const rows=[1,2,3].map(id=>({id:String(id),artist:'Автор',title:'Песня '+id,ms:180000,n:2}));
 const x=fixture({rows});
 const host=x.document.createElement('div');host.isConnected=true;host.dataset.view='list';
 x.navigatePage('/replacements');x.mountPage(host);
 assert.equal(x.room.parentElement,host);
 await x.click('mix:open');assert.equal(x.history.location.pathname,'/replacements/recommendations');
 host.dataset.view='mix';x.mountPage(host);
 await until(()=>x.mix.rows.length===3);
 await x.click('mix:play:1');await until(()=>!!x.audio);
 const panel=()=>x.nodes.get('aside').innerHTML;
 assert.match(panel(),/Далее в очереди/);assert.match(panel(),/Текст песни/);
 assert.doesNotMatch(panel(),/class="now-box mix-reason"/);
 await x.click('mix:why:2');assert.match(panel(),/class="now-box mix-reason"/);
 await x.click('mix:now');assert.match(panel(),/Песня 1/);
 await x.click('mix:pick:3');assert.match(panel(),/Песня 1/);
 await x.api.skipToNext();assert.match(panel(),/Песня 2/);
 x.history.push('/collection/tracks');x.unmountPage(host);
 assert.equal(x.room.isConnected,false);assert.equal(x.virtual.track.title,'Песня 2');
 assert.equal(x.virtual.paused,false);
 x.history.push('/replacements/recommendations');x.mountPage(host);
 assert.equal(x.room.parentElement,host);assert.match(panel(),/Песня 2/);
 await x.click('mix:return');assert.equal(x.history.location.pathname,'/replacements')
});
