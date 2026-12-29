// Изолированные проверки обработчиков расширения. Сеть и аудиоустройства не используются.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'replacements.js'),'utf8');
const uri=n=>'spotify:track:'+n.repeat(22);
const track={uri:uri('A'),title:'Трек',artist:'Исполнитель',ms:180000,playable:true,mark:160000,
 variants:[{kind:'local',key:'one',id:'file:1',ms:125000,source:'Файл'}],status:'compare'};
function fixture(){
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
  return {isConnected:false,dataset:{},classList:{add(){},remove(){},toggle(){},contains(){return false}},
   append(){},remove(){},querySelector(selector){
    if(!nodes.has(selector))nodes.set(selector,element());
    return nodes.get(selector)
   }}
 }
 const document={head:element(),body:element(),createElement:element,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
 const context={window:{Spicetify:S,addEventListener(){}},document,AbortSignal,URL,opened,
  setTimeout:(f,n)=>{if(n===100){f();return}timers.push([f,n]);return timers.length},clearTimeout(){},
  fetch:async(url,opt)=>{
   const op=url.split('/').pop(),body=JSON.parse(opt.body);calls.push([op,body]);
   if(op==='audio')throw Error('Тестовый отказ');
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
  'replacementChoice,reportPlayback,',
  'setRow(t){selected=t.uri;known.set(t.uri,t)},getJob:()=>job,row:()=>selectedRow()};'
 ].join('\n'));
 vm.runInNewContext(code,context);
 return {...context.window.tests,calls,player,timers,notifications,menus,opened,nodes};
}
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
test('Панель показывает причину, действия и предупреждение о разнице длительности',()=>{
 const x=fixture();x.setRow({...track,record:{id:'1',unversioned:true},variants:[{...track.variants[0],review:true}]});
 x.renderPanel();const html=x.nodes.get('aside').innerHTML;
 for(const part of ['Свой файл','Другая запись','Только Spotify','Разница в длительности','без номера версии','1:53'])
  assert.ok(html.includes(part),part)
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
