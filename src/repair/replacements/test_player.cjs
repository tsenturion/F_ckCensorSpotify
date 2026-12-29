// Изолированные проверки обработчиков расширения. Сеть и аудиоустройства не используются.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'replacements.js'),'utf8');
const uri=n=>'spotify:track:'+n.repeat(22);
const track={uri:uri('A'),title:'Трек',artist:'Исполнитель',ms:180000,playable:true,mark:160000,
 variants:[{kind:'local',key:'one',id:'file:1',ms:125000,source:'Файл'}],status:'compare'};
function fixture(mixAudio=async()=>new ArrayBuffer(16)){
 const calls=[],timers=[],notifications=[],menus=[],opened=[];
 const player={item:{uri:uri('A'),name:'Трек',artists:[{name:'Исполнитель'}]},duration:180000,isPaused:true,positionAsOfTimestamp:97000};
 const api={
  getState:()=>player,play:()=>calls.push(['play']),pause:()=>{player.isPaused=true;calls.push(['pause'])},
  resume:()=>{player.isPaused=false;calls.push(['resume'])},seekTo:ms=>calls.push(['seek',ms])
 };
 class Item{
  constructor(name,click,visible){Object.assign(this,{name,click,visible})}
  register(){menus.push(this)}
 }
 const S={Platform:{PlayerAPI:api},Player:{origin:api},ContextMenu:{Item,SubMenu:Item},showNotification:m=>notifications.push(m)};
 const nodes=new Map();
 function element(){
 return {isConnected:false,dataset:{},style:{setProperty(){}},setAttribute(key,v){this[key]=v},
  classList:{add(){},remove(){},toggle(){},contains(){return false}},
  append(el){el.isConnected=true},remove(){this.isConnected=false},closest:()=>null,focus(){},blur(){},setSelectionRange(){},
  querySelectorAll:()=>[],querySelector(selector){
    if(!nodes.has(selector))nodes.set(selector,element());
    return nodes.get(selector)
   }}
 }
 const document={head:element(),body:element(),createElement:element,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 const context={window:{Spicetify:S,addEventListener(){}},document,AbortSignal,URL,opened,innerWidth:1250,innerHeight:900,
  setTimeout:(f,n)=>{if(n===100){f();return}timers.push([f,n]);return timers.length},clearTimeout(){},
  fetch:async(url,opt)=>{
   const op=url.split('/').pop(),body=JSON.parse(opt.body);calls.push([op,body]);
   if(op==='audio')throw Error('Тестовый отказ');
   if(op==='mixAudio'||op==='listenAudio')return {ok:true,arrayBuffer:()=>mixAudio(body.id)};
   const data=op==='mark'?{version:2,rows:[{...track,marked:true,uri:body.uri,mark:body.ms}]}:
    op==='approve'?{version:3,rows:[{...track,uri:body.uri,title:body.track.title,artist:body.track.artist,
     marked:true,status:'approved',chosen:'file:full',approved:body.id,bookmark:body.id,
     variants:[{...track.variants[0],key:'local:full#1',id:'file:full'},{kind:'reference',key:body.id,id:body.id,
      source:'SoundCloud',full:true,ms:12000}]}]}:
    op==='refresh'?{wait:18}:{same:true};
   return {ok:true,json:async()=>data}
  }};
 const code=source.replace('__CSS__',"''").replace('startup();',[
  'S=window.Spicetify;engine.api=S.Platform.PlayerAPI;offline=false;',
  'openRoom=uri=>opened.push(uri);',
  'window.tests={click:handleReplacementAction,preview:togglePreview,update,registerMenu,sync,renderPanel,',
  'replacementChoice,reportPlayback,orderedFiles,mix,mixTracks,shuffleMix,mixPlaylist,updateMixQueue,',
  'room,mixBar,engineTick,syncMixControls,initMix(ctx){audioContext=ctx;engine.ready=true;mix.active=true},',
  'showRoom,showList(rows,scope="all",query=""){mix.active=false;room.isConnected=true;state.rows=rows;',
  'known=new Map(rows.map(t=>[t.uri,t]));tab=scope;filter=query;selected="";showRoom(false)},',
  'setRow(t){selected=t.uri;known.set(t.uri,t)},getJob:()=>job,row:()=>selectedRow()};'
 ].join('\n'));
 vm.runInNewContext(code,context);
 return {...context.window.tests,calls,player,timers,notifications,menus,opened,nodes};
}
test('Свой файл ставит совпадения первыми, затем сортирует по свежести',()=>{
 const x=fixture();
 const row={title:'Ёлка',artist:'Автор, Другой'};
 const list=[
  {artist:'Не он',title:'Другое',name:'01.mp3',recent:5},
  {artist:'Автор',title:'Другое',name:'02.mp3',recent:4},
  {artist:'Другой',title:'Елка',name:'03.mp3',recent:1},
  {artist:'Автор',title:'Ёлка',name:'04.mp3',recent:3},
  {artist:'',title:'',name:'альбом/Автор — Елка.mp3',recent:2},
  {artist:'Не он',title:'Другое',name:'06.mp3',recent:8}];
 assert.deepEqual(x.orderedFiles(row,list).map(f=>f.recent),[3,1,2,4,8,5]);
});
test('Рекомендации сортируются и играют по ID без привязки Spotify',()=>{
 const x=fixture(),m=x.mix;
 m.rows=[{id:'1',artist:'А',title:'Я',n:3,common:0},{id:'2',artist:'Б',title:'Б',n:1,common:1},
         {id:'3',artist:'В',title:'А',n:0,common:0}];
 const ids=()=>x.mixTracks().map(t=>t.id).join('');
 for(const [order,result] of Object.entries({frequency:'123',artist:'123',title:'321',newcomers:'321',duets:'213'})){
  m.order=order;assert.equal(ids(),result)
 }
 x.shuffleMix();const shuffled=ids();assert.equal(ids(),shuffled);
 assert.equal(Array.from(shuffled).sort().join(''),'123');x.shuffleMix();
 m.saved.add('3');m.hidden.add('3');m.scope='saved';assert.equal(ids(),'3');
 m.scope='all';assert.equal(ids(),'21');
 m.available.add('2');const queue=x.mixPlaylist();assert.equal(queue.length,1);
 assert.equal(queue[0].id,'2');
 assert.equal(queue[0].uri,undefined);
 assert.equal(x.calls.length,0);
});
function mixFixture(read){
 const x=fixture(read),m=x.mix,sources=[];
 const noop=()=>{},gain={setValueAtTime:noop,linearRampToValueAtTime:noop,cancelScheduledValues:noop};
 x.initMix({currentTime:0,resume:async()=>{},decodeAudioData:async raw=>({duration:raw.byteLength}),
  createGain:()=>({gain,connect:noop,disconnect:noop}),
  createBufferSource(){const src={connect:dest=>dest,start:noop,stop:noop};sources.push(src);return src}});
 m.rows=['1','2','3','4'].map(id=>({id,title:'Запись '+id,artist:'Автор',ms:30000}));
 m.available=new Set(['2','3','4']);m.hidden.add('3');
 return {...x,m,sources}
}
test('Рекомендации ставят Spotify на паузу и возобновляют текущую запись без перезапуска',async()=>{
 const x=mixFixture();x.player.isPaused=false;
 await x.click('mix:start');
 const s=x.m.session;
 assert.equal(s.track.id,'2');assert.equal(s.queue.length,2);
 assert.equal(x.player.isPaused,true);assert.equal(x.player.item.uri,track.uri);
 assert.equal(s.player.paused,false);
 x.room.isConnected=true;x.syncMixControls();
 const main=x.nodes.get('.mix-start');
 assert.equal(main['aria-label'],'Пауза');
 s.player.currentTime=5;
 await x.click('mix:start');assert.equal(s.player.paused,true);
 assert.equal(main['aria-label'],'Воспроизвести');
 await x.click('mix:start');assert.equal(s.player.currentTime,5);
 assert.equal(main['aria-label'],'Пауза');
 assert.deepEqual(x.calls.filter(([op])=>op==='mixAudio').map(c=>c[1].id),['2']);
 assert.equal(x.calls.filter(([op])=>op==='pause').length,1);
 assert.equal(x.calls.some(([op])=>['play','resume','seek'].includes(op)),false)
});
test('Рекомендации переходят только по своей очереди, в конце останавливаются',async()=>{
 const x=mixFixture();await x.click('mix:start');
 x.sources[0].onended();await new Promise(setImmediate);
 assert.equal(x.m.session.track.id,'4');
 await x.click('mix:start');assert.equal(x.m.session.paused,true);
 await x.click('mix:start');assert.equal(x.m.session.track.id,'4');
 x.sources.at(-1).onended();await new Promise(setImmediate);
 assert.equal(x.m.session.ended,true);assert.equal(x.m.session.paused,true);
 assert.equal(x.calls.some(([op])=>['play','resume','seek'].includes(op)),false);
 x.player.isPaused=false;x.engineTick();assert.equal(x.m.session,null)
});
test('Рекомендации игнорируют устаревшую загрузку, поддерживают паузу до декодирования',async()=>{
 let done;const x=mixFixture(id=>id==='2'?new Promise(r=>{done=r}):new ArrayBuffer(7));
 const first=x.click('mix:start');
 const second=x.click('mix:play:4');await x.click('mix:start');
 await second;done(new ArrayBuffer(30));await first;
 assert.equal(x.m.session.track.id,'4');assert.equal(x.m.session.player.paused,true);
 assert.equal(x.m.session.player.duration,7);
 await x.click('mix:toggle');assert.equal(x.m.session.player.paused,false);
 await x.click('mix:stop');assert.equal(x.m.session,null);assert.equal(x.mixBar.isConnected,false)
});
test('Рекомендации при ошибке не возвращают старую музыку Spotify',async()=>{
 const x=mixFixture(async()=>{throw Error('Ошибка чтения')});x.player.isPaused=false;
 await x.click('mix:start');
 assert.equal(x.m.session,null);assert.equal(x.player.isPaused,true);
 assert.ok(x.notifications.at(-1).includes('Ошибка чтения'));
 assert.equal(x.calls.some(([op])=>['play','resume'].includes(op)),false)
});
test('Рекомендации показывают следующую запись и не сбрасывают выбранную вручную карточку',async()=>{
 const x=mixFixture();
 x.room.isConnected=true;
 x.room.querySelector('.mix-item.now').scrollIntoView=()=>{};
 await x.click('mix:start');
 assert.ok(x.m.session,JSON.stringify(x.calls));
 assert.equal(x.m.selected,'2');
 await x.click('mix:forward');assert.equal(x.m.selected,'4');
 await x.click('mix:pick:1');
 await x.click('mix:previous');assert.equal(x.m.session.track.id,'2');
 assert.equal(x.m.selected,'1')
});
test('Замены запускают только доступные записи вкладки и поиска, пауза сохраняет позицию',async()=>{
 const x=mixFixture();
 const row={...track,chosen:'file:1',status:'done'},second={...row,uri:uri('B'),title:'Трек 2'};
 x.showList([track,{...row,uri:uri('C'),title:'Ещё'},row,{...row,uri:uri('D'),blocked:true},
  {...row,uri:uri('E'),variants:[]},second],'done','Трек');
 assert.equal(x.nodes.get('.listen-start').disabled,false);
 assert.equal((x.nodes.get('.entries').innerHTML.match(/entry-listen/g)||[]).length,2);
 await x.click('listen');
 const s=x.m.session;
 assert.ok(s,JSON.stringify(x.calls));assert.equal(s.queue.length,2);
 assert.equal(s.track.id,row.uri);
 assert.equal(x.nodes.get('.listen-start')['aria-label'],'Пауза');
 s.player.currentTime=5;await x.click('listen:'+row.uri);
 assert.equal(s.player.paused,true);
 await x.click('listenFull');assert.equal(s.player.currentTime,5);
 x.sources.at(-1).onended();await new Promise(setImmediate);
 assert.equal(x.row().uri,second.uri);assert.equal(x.m.session.index,1);
 assert.deepEqual(x.calls.filter(([op])=>op==='listenAudio').map(c=>c[1].uri),[row.uri,second.uri]);
 assert.ok(!x.calls.some(([op])=>['play','resume','select','playback','mixAudio','audio'].includes(op)));
});
test('Замены позволяют слушать другой вариант без подтверждения и пропускают недоступные файлы',async()=>{
 const x=mixFixture(),local=track.variants[0],stored={kind:'fcensor',id:'fcensor:1',key:'k',version:'8',stored:true};
 const row={...track,variants:[local,stored],chosen:local.id};
 x.showList([row,{...track,uri:uri('B'),variants:[{...stored,stored:false}]}]);
 await x.click('next');await x.click('listenFull');
 assert.ok(x.m.session,JSON.stringify(x.calls));
 assert.equal(x.m.session.track.replacement.id,stored.id);
 assert.equal(x.m.session.track.replacement.version,'8');
 assert.equal(x.m.session.queue.length,1);assert.equal(x.row().chosen,local.id);
 assert.ok(!x.calls.some(([op])=>['select','playback','approve'].includes(op)));
 await x.click('mix:stop');x.showList([{...row,variants:[{kind:'reference'}]}]);
 assert.equal(x.nodes.get('.listen-start').disabled,true)
});
test('Замены и рекомендации не перезаписывают очередь друг друга при просмотре',async()=>{
 const x=mixFixture();x.showList([track,{...track,uri:uri('B')}]);await x.click('listen');
 x.m.active=true;x.updateMixQueue();x.syncMixControls();
 assert.equal(x.m.session.queue.length,2);assert.equal(x.nodes.get('.mix-start')['aria-pressed'],'false');
 await x.click('mix:forward');assert.equal(x.m.session.track.id,uri('B'));assert.equal(x.m.active,true);
 x.room.querySelector('.mix-item.now').scrollIntoView=()=>{};
 await x.click('mix:start');assert.equal(x.m.session.track.id,'2');
 x.showList([track]);assert.equal(x.nodes.get('.listen-start')['aria-pressed'],'false');
 await x.click('listen');assert.equal(x.m.session.track.id,track.uri)
});
test('Первое нажатие фиксирует 1:37, второе открывает тот же трек',async()=>{
 const x=fixture();
 await Promise.all([x.click('flag'),x.click('flag')]);
 const marks=x.calls.filter(([op])=>op==='mark');
 assert.equal(marks.length,1);
 assert.equal(marks[0][1].ms,97000);
 assert.equal(marks[0][1].uri,track.uri);
 x.player.positionAsOfTimestamp=140000;
 await x.click('flag');
 assert.deepEqual(x.opened,[track.uri]);
 assert.equal(x.calls.filter(([op])=>op==='mark').length,1)
});
test('Флажок в предупреждении сохраняет исходный URI при смене песни',async()=>{
 const x=fixture();x.setRow({...track,status:'warn',record:{id:'1'}});
 const saving=x.click('mark');x.player.item.uri=uri('B');await saving;
 assert.deepEqual(x.opened,[track.uri])
});
test('Меню регистрируется один раз и отличает другую запись от цензуры',async()=>{
 const x=fixture();x.registerMenu();x.registerMenu();
 assert.equal(x.menus.length,1);
 const menu=x.menus[0];
 assert.equal(menu.visible([track.uri]),true);
 assert.equal(menu.visible([track.uri,uri('B')]),false);
 await menu.click.find(i=>i.name==='Другая запись').click([track.uri]);
 assert.equal(x.calls.find(c=>c[0]==='mark')[1].wrong,true)
});
test('Тайм-аут переключения Spotify не затрагивает чужой трек',async()=>{
 const x=fixture();x.player.item.uri=uri('B');
 await x.preview(track,'a');
 assert.equal(x.getJob(),null);
 assert.ok(!x.calls.some(c=>['seek','pause','resume'].includes(c[0])))
});
test('Старый таймер не ставит на паузу другую песню',async()=>{
 const x=fixture();await x.preview(track,'a');
 assert.ok(x.calls.some(([op,n])=>op==='seek'&&n===154000));
 x.player.item.uri=uri('B');x.timers.find(t=>t[1]===12000)[0]();
 assert.ok(!x.calls.some(c=>c[0]==='pause'));
 assert.equal(x.getJob(),null)
});
test('Короткий вариант начинается на 1:53 и возвращает управление при ошибке',async()=>{
 const x=fixture();x.player.isPaused=false;x.player.timestamp=Date.now();
 await x.preview(track,'b');
 assert.equal(x.calls.find(c=>c[0]==='audio')[1].start,113000);
 assert.ok(x.calls.some(c=>c[0]==='resume'))
});
test('Ограничение повторной проверки объясняется пользователю',async()=>{
 const x=fixture();await x.click('refresh');assert.match(x.notifications[0],/18 с/)
});
test('Панель показывает версии, действия и предупреждение о разнице длительности',async()=>{
 const x=fixture();x.setRow({...track,record:{id:'1',unversioned:true},variants:[{...track.variants[0],review:true}]});
 x.renderPanel();const html=x.nodes.get('aside').innerHTML;
 for(const part of ['<span class="cut">Файл</span>','Все версии','Добавить свой файл',
  'Разница в длительности','Найти ещё'])
  assert.ok(html.includes(part),part)
 await x.click('panelActions');const actions=x.nodes.get('aside').innerHTML;
 for(const part of ['Другая запись','Только Spotify','Отметить цензуру'])
  assert.ok(actions.includes(part),part);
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
 assert.ok(!html.includes('data-rpl="preview:b"'))
});
test('Кнопка «Подходит» запускает загрузку полного файла',async()=>{
 const x=fixture();x.setRow(reference);
 await x.click('approve');
 const call=x.calls.find(([op])=>op==='approve');
 assert.ok(call,'Запрос approve');
 assert.equal(call[1].uri,reference.uri);
 assert.equal(call[1].id,reference.variants[0].id);
 assert.match(x.notifications[0],/Скачиваю полный файл/);
});
test('Успешная загрузка сохраняет статус «Подходит»',async()=>{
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
test('Запись из базы звучит без явного выбора и не меняет статус',()=>{
 const x=fixture();
 x.setRow({...track,status:'warn',chosen:'',auto:database.id,record:{id:'1'},variants:[database]});
 assert.equal(x.replacementChoice(track.uri).id,database.id);
 x.reportPlayback(track.uri,database);
 assert.equal(x.calls.filter(([op])=>op==='playback').length,0);
 assert.equal(x.row().status,'warn');
 assert.equal(x.row().chosen,'');
});
test('Ручной выбор остаётся важнее записи из базы',()=>{
 const x=fixture();
 x.setRow({...track,chosen:'file:1',auto:database.id,status:'done',variants:[track.variants[0],database]});
 assert.equal(x.replacementChoice(track.uri).id,'file:1');
});
