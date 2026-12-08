/* Shared desktop update banner and panel. All remote strings are plain text. */
(()=>{
 let state={status:'idle'},pending=false;
 const elements=id=>document.getElementById(id);
 const busy=()=>['checking','downloading','verifying','installing'].includes(state.status);
 const downloadStates=['available','downloading','verifying','ready','installing'];
 for(const badge of document.querySelectorAll('.update-badge'))badge.innerHTML=icon('refresh');
 elements('update-close').innerHTML=elements('update-banner-dismiss').innerHTML=icon('close');
 function render(value){
  state=value;
  const available=downloadStates.includes(state.status)&&state.version!==state.currentVersion;
  const show=available&&(state.dismissedVersion!==state.version||['downloading','verifying','ready','installing'].includes(state.status));
  elements('update-banner').classList.toggle('hidden',!show);
  elements('update-menu-dot').classList.toggle('has-update',available);
  const titles={idle:'Обновления MRX',checking:'Проверяем новую версию',available:'Новая версия уже здесь',downloading:'Скачиваем обновление',verifying:'Почти готово',ready:'Можно устанавливать',installing:'Обновляем MRX',current:'Вы в актуальной версии',error:'Попробуем ещё раз',unsupported:'Обновления MRX'};
  const label=state.status==='ready'?'Установить и перезапустить':state.status==='available'||state.status==='error'&&state.version?'Скачать обновление':state.status==='downloading'?'Загрузка…':state.status==='verifying'?'Проверка…':state.status==='installing'?'Установка…':'Проверить обновления';
  elements('update-title').textContent=titles[state.status]||titles.idle;
  elements('update-message').textContent=state.message||'Новые функции, исправления и улучшения — в одном месте.';
  elements('update-version').textContent=state.version&&available?`MRX ${state.currentVersion} → ${state.version}`:`MRX ${state.currentVersion||''}`;
  elements('update-banner-title').textContent=state.status==='ready'?`MRX ${state.version} готов к установке`:`Доступен MRX ${state.version||''}`;
  elements('update-banner-subtitle').textContent=state.status==='downloading'?`Загружено ${state.percent||0}%`:state.status==='ready'?'Перезапустите браузер, когда будете готовы.':state.status==='verifying'?'Проверяем файл обновления…':'Новые возможности и улучшения';
  elements('update-primary').textContent=elements('update-banner-action').textContent=label;
  elements('update-primary').disabled=elements('update-banner-action').disabled=busy()||pending||state.supported===false;
  elements('update-notes').textContent=state.notes||'Здесь появится описание следующей версии.';
  const loading=['downloading','verifying','installing'].includes(state.status);
  elements('update-progress').hidden=!loading;
  elements('update-progress').querySelector('i').style.transform=`scaleX(${Math.min(1,Math.max(0,(state.percent||0)/100))})`;
  elements('update-progress-label').textContent=state.status==='downloading'?`${state.percent||0}% · ${((state.received||0)/1048576).toFixed(1)} из ${((state.size||0)/1048576).toFixed(1)} МБ`:state.message||'';
  elements('update-cancel').hidden=state.status!=='downloading';
  elements('update-release').hidden=!state.version;
 }
 async function action(){
  if(busy()||pending)return;pending=true;render(state);
  try{if(state.status==='ready')await nova.updates.install();else if(state.status==='available'||state.status==='error'&&state.version)await nova.updates.download();else await nova.updates.check();}
  finally{pending=false;render(await nova.updates.get());}
 }
 window.mrxOpenUpdates=()=>{elements('side-downloads').classList.remove('active');for(const id of ['panel','vpn-panel','import-panel','pw-panel','downloads-panel'])elements(id).classList.add('hidden');elements('update-panel').classList.remove('hidden');nova.updates.get().then(render);};
 elements('update-close').onclick=()=>elements('update-panel').classList.add('hidden');
 elements('update-banner-details').onclick=window.mrxOpenUpdates;
 elements('update-banner-action').onclick=elements('update-primary').onclick=action;
 elements('update-banner-dismiss').onclick=async()=>render(await nova.updates.dismiss());
 elements('update-cancel').onclick=async()=>render(await nova.updates.cancel());
 elements('update-release').onclick=()=>nova.updates.release();
 nova.updates.onState(render);nova.updates.get().then(render);
 window.mrxRenderUpdate=render;
})();
