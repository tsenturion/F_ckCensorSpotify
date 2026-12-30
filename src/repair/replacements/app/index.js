// Страницей и историей управляет Spotify. Плеер живёт в расширении
// и продолжает работать, когда React размонтирует страницу.
function ReplacementsPage(){
 const {React,Platform}=Spicetify;
 const host=React.useRef(null);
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
 return React.createElement('div',{ref:host,id:'rpl-page'})
}
function render(){
 return Spicetify.React.createElement(ReplacementsPage)
}
