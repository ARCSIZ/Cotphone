(() => {
  'use strict';
  function open(view,tab) {
    const dialog=document.createElement('dialog');
    dialog.style.cssText='border:0;background:var(--bg,#0b0b0c);color:white;width:100%;max-width:100%;height:100dvh;max-height:100dvh;margin:0;padding:12px;';
    const close=document.createElement('button');
    close.className='btn-pill outline';close.type='button';close.textContent='Назад';close.onclick=()=>dialog.close();
    const frame=document.createElement('iframe');
    frame.title='Cotphone RP';frame.src='rp-app.html?'+new URLSearchParams({view, ...(tab ? {tab} : {})});
    frame.style.cssText='width:100%;height:calc(100% - 40px);border:0;display:block;margin-top:6px';
    dialog.append(close,frame);document.body.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
  }
  function bind(button,kind,orgId,request,notify) {
    if (!button) return;
    button.addEventListener('click',async()=>{
      const passport=prompt('Номер паспорта нового владельца');
      if(!passport || !/^[1-9]\d{0,14}$/.test(passport.trim())) return;
      button.disabled=true;
      try{
        await request('/api/rp/transfers',{method:'POST',body:{kind,orgId,passport:passport.trim()}});
        notify('Предложение отправлено. Получатель ответит в разделе «Передачи» USA.gov.');
      }catch(err){
        notify(err?.data?.error==='duplicate'?'Предложение уже открыто. Проверьте «Передачи» в USA.gov.':'Передача не создана. Проверьте, что паспорт действителен.');
      }finally{button.disabled=false;}
    });
  }
  window.RpLinks={open,bind};
  document.querySelectorAll('[data-rp-view]').forEach(b=>b.addEventListener('click',()=>open(b.dataset.rpView)));
})();
