// Полное родное меню трека (исполнители, альбом, радио, таймер сна, сведения,
// «Поделиться») живёт в отдельном модуле Spotify. Spicetify.ReactComponent.TrackMenu
// в этой сборке — только новая часть по массиву uris, поэтому сначала ищем
// исходный компонент, а новый используем как запасной вариант.
const legacyTrackMenuSignature=fn=>typeof fn==='function'&&
 ['onOpenListeningActivity','albumUri','canSaveToLibrary','leadingActions'].every(k=>String(fn).includes(k));
function legacyTrackMenu(){
 if(window.__rplLegacyTrackMenu)return window.__rplLegacyTrackMenu;
 if(typeof n!=='function')return null;
 const modules=Object.assign({},n.m||{},window.__webpack_modules__||{});
 for(const [id,factory] of Object.entries(modules)){
  if(!legacyTrackMenuSignature(factory))continue;
  try{
   const found=Object.values(n(id)||{}).find(x=>legacyTrackMenuSignature(x?.type||x));
   if(found){window.__rplLegacyTrackMenu=found;return found}
  }catch{}
 }
 return null
}
function spotifyTrackMenu(){
 return legacyTrackMenu()||Spicetify.ReactComponent.TrackMenu
}
function TrackPopup({request,close}){
 const {React,ReactComponent:ui}=Spicetify,h=React.createElement;
 const Menu=React.useMemo(spotifyTrackMenu,[]);
 React.useLayoutEffect(()=>{
  if(!Menu||!ui.RightClickMenu){request.fallback();close();return}
  const timer=setTimeout(()=>{
   const el=document.querySelector('[data-rpl-trigger]');
   if(el)el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:request.x,clientY:request.y,button:2}))
  },40);
  const check=setTimeout(()=>{
   if(!document.querySelector('[role="menu"],[data-context-menu-open]')){
    request.trace('Нет открытого меню');request.fallback();close()
   }
  },650);
  return ()=>{clearTimeout(timer);clearTimeout(check)}
 },[]);
 if(!Menu||!ui.RightClickMenu)return null;
 const leading=ui.MenuItem?request.actions.map(([label,run])=>h(ui.MenuItem,{key:label,onClick:()=>{close();run()}},label)):null;
 // Подменю «Замены» Spotify добавляет сам через зарегистрированный ContextMenu.
 const menu=legacyTrackMenuSignature(Menu?.type||Menu)
  ?h(Menu,{uri:request.uri,artists:request.artists||[],albumUri:request.albumUri,leadingActions:leading})
  :h(Menu,{uris:[request.uri],uids:[],contextUri:request.contextUri,removePlaylistItems:false,canRemovePlaylistItems:false,leadingActions:leading});
 const popup=h(ui.RightClickMenu,{trigger:'right-click',action:'open',renderInline:true,menu,onHide:close,onShow:()=>request.trace('Открыто'),placement:'bottom-end'},
  h('button',{'data-rpl-trigger':'',tabIndex:-1,style:{position:'fixed',top:request.y,left:request.x,width:1,height:1,opacity:0,pointerEvents:'none'}}));
 return Spicetify.ReactDOM.createPortal(popup,document.body)
}
// Страницей и историей управляет Spotify. Плеер живёт в расширении
// и продолжает работать, когда React размонтирует страницу.
function ReplacementsPage(){
 const {React,Platform}=Spicetify;
 const host=React.useRef(null);
 const [popup,setPopup]=React.useState(null);
 const Boundary=React.useMemo(()=>class extends React.Component{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true}}
  componentDidCatch(e){this.props.request.trace('Сбой '+e.name+' '+String(e.message).slice(0,90));this.props.request.fallback();setPopup(null)}
  render(){return this.state.failed?null:this.props.children}
 },[]);
 React.useLayoutEffect(()=>{
  const open=e=>{e.preventDefault();setPopup(e.detail)};
  document.addEventListener('rpl-track-popup',open);
  return ()=>document.removeEventListener('rpl-track-popup',open)
 },[]);
 React.useLayoutEffect(()=>{
  const node=host.current;
  const notify=type=>document.dispatchEvent(new CustomEvent(type,{detail:node}));
  const refresh=()=>{
   const path=Platform.History.location.pathname;
   if(!/^\/replacements(?:\/|$)/.test(path))return;
   node.dataset.view=path.split('/')[2]==='recommendations'?'mix':'list';
   notify('rpl-mount')
  };
  const stop=Platform.History.listen(refresh);
  refresh();
  return ()=>{stop?.();notify('rpl-unmount')}
 },[]);
 return React.createElement(React.Fragment,null,React.createElement('div',{ref:host,id:'rpl-page'}),
  popup&&React.createElement(Boundary,{request:popup,key:popup.key},
   React.createElement(TrackPopup,{request:popup,close:()=>{setPopup(null);popup.closed()}})))
}
function render(){
 return Spicetify.React.createElement(ReplacementsPage)
}
