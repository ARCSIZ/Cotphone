(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const mode = new URLSearchParams(location.search).get('view');
  const isEvents = mode === 'events';
  const isGov = mode === 'gov';
  const isReview = mode === 'review';
  const isStats = mode === 'stats';
  const base = window.CotphoneApiBase;
  const headers = {
    events: ['Афиша', 'Серверные RP и события организаций'],
    gov: ['Реестры USA.gov', 'Транспорт, автомастерская и снаряжение персонажа'],
    review: ['Заявки USA.gov', 'Решения по регистрации и лицензиям'],
    stats: ['Моя статистика', 'Ваши решения и действия в админке'],
  };
  const [title, subtitle] = headers[mode] || ['Объявления', 'Вакансии, услуги и купля-продажа'];
  $('title').textContent = title;
  $('subtitle').textContent = subtitle;
  document.title = title;
  const params = new URLSearchParams(location.search);
  const section = params.get('tab');
  document.documentElement.dataset.view = mode || 'ads';
  if (params.get('embedded') === '1') document.querySelector('header').hidden = true;
  let tab = isGov ? (['equipment','invoices','transfers'].includes(new URLSearchParams(location.search).get('tab')) ? new URLSearchParams(location.search).get('tab') : 'vehicle') : isReview ? 'pending' : '';
  let search, settings, selectedPost, generation = 0;
  const labels = { sale:'Куплю / продам',service:'Услуги',job:'Вакансии',event:'Событие',
    vehicle:'Мои авто',workshop:'Автомастерская',license:'Лицензия',equipment:'ООС-регистрация',
    pending:'На рассмотрении',approved:'Одобрено',rejected:'Отклонено',revoked:'Отозвано' };
  const errorLabels = {
    character_locked:'Выберите одобренного персонажа в USA.gov.',
    no_token:'Откройте Котфон через Telegram.',
    insufficient_role:'У вашей роли нет доступа к этому действию.',
    duplicate:'Такая запись уже существует. Проверьте номер авто или действующую передачу.',
    post_limit:'Достигнут лимит активных публикаций.',
    organization_limit:'У получателя достигнут лимит организаций.',
    invalid_photos:'Проверьте количество и формат фотографий.',
    invalid_schedule:'Проверьте дату, время начала и окончания.',
    invalid_decision:'Укажите причину отказа.',
    already_reviewed:'По заявке уже принято решение.',
    invalid_event_link:'Событие недоступно для привязки.',
    insufficient_funds:'На кошельке недостаточно средств.',
    invoice_limit:'У бизнеса слишком много неоплаченных счетов.',
    organization_changed:'Владение организацией уже изменилось.',
    character_birth_date_required:'У персонажа должна быть корректная дата рождения.',
  };
  const fieldLabels = {
    name:'Название / модель',plate:'Номер',source:'Способ получения',modifications:'Начальные модификации',
    types:'Виды работ',description:'Описание работ',category:'Категория',quantity:'Количество',purpose:'Цель',
    substances:'Злоупотребление веществами',convicted:'Судимость за насилие',citizen:'Гражданство США',
    date:'Дата получения в RP',evidence:'Доказательства',age:'Возраст',ownerName:'Владелец',
  };
  const initialToken = () => {
    try { return window.parent.PhoneAuth?.token || window.parent.parent.PhoneAuth?.token || sessionStorage.getItem('authToken'); }
    catch { return sessionStorage.getItem('authToken'); }
  };
  async function api(path, method='GET', body) {
    const token = initialToken();
    if (!token) throw Error('no_token');
    const form = body instanceof FormData;
    const headers = { Authorization:'Bearer '+token };
    if (body && !form) headers['Content-Type']='application/json';
    const response = await fetch(base+path,{method,headers,body:body && (form ? body : JSON.stringify(body))});
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'server_error');
    return data;
  }
  function node(tag,text,cls) {
    const element=document.createElement(tag);
    if (text != null) element.textContent=text;
    if (cls) element.className=cls;
    return element;
  }
  function message(text) {
    $('message').textContent=text || '';
    $('message').hidden=!text;
  }
  const describe = err => errorLabels[err.message] || 'Операция не выполнена. Проверьте данные и попробуйте снова.';
  function button(label,fn,cls) {
    const b=node('button',label,cls);
    b.type='button';
    b.onclick=async () => {
      b.disabled=true;
      try { await fn(); } catch (err) { message(describe(err)); }
      finally { b.disabled=false; }
    };
    return b;
  }
  function actionRow(card) {
    const row=node('div',null,'actions'); card.append(row); return row;
  }
  const dateText = value => new Date(value).toLocaleString('ru-RU',{dateStyle:'medium',timeStyle:'short'});
  const objectUrls=[];
  function photos(card,urls) {
    if (!urls?.length) return;
    const row=node('div',null,'photos');
    for (const url of urls) {
      if (!/^\/api\/rp\/media\/\d+\.(jpg|png|webp|gif)$/.test(url)) continue;
      const link=node('a');link.target='_blank';link.rel='noopener noreferrer';
      const image=node('img');image.alt='Фото из заявки';image.loading='lazy';
      link.append(image);row.append(link);
      fetch(base+url,{headers:{Authorization:'Bearer '+initialToken()}})
        .then(response=>{if(!response.ok)throw Error('photo');return response.blob();})
        .then(blob=>{
          if(!link.isConnected)return;
          const objectUrl=URL.createObjectURL(blob);
          image.src=objectUrl;link.href=objectUrl;
          objectUrls.push(objectUrl);
        })
        .catch(()=>{image.alt='Фото недоступно';});

    }
    card.append(row);
  }
  function appendDetails(card,data) {
    for (const [key,value] of Object.entries(data || {})) {
      if (key==='photos' || value==null || value==='') continue;
      const text = key === 'category' ? settings?.catalog?.categories?.[value] || value :
        typeof value==='boolean' ? (value?'Да':'Нет') : Array.isArray(value) ? value.join(', ') : value;
      card.append(node('p',`${fieldLabels[key] || key} · ${text}`,'meta'));
    }
    photos(card,data?.photos);
  }
  function tabs(items) {
    $('tabs').replaceChildren(...items.map(([key,label])=>{
      const b=button(label,()=>{tab=key;selectedPost=null;return load();});
      b.setAttribute('aria-pressed',String(tab===key)); return b;
    }));
  }
  function edit(heading,build,submit) {
    const form=node('form'), error=node('p',null,'status'), h=node('h2',heading);
    $('editor').replaceChildren(h,form,error);
    const data=build(form);
    const save=node('button','Сохранить','primary'); save.type='submit'; form.append(save);
    form.onsubmit=async e=>{
      e.preventDefault(); save.disabled=true; error.textContent='';
      try { await submit(data); $('dialog').close(); await load(); }
      catch (err) { error.textContent=describe(err); }
      finally { save.disabled=false; }
    };
    if (!$('dialog').open) $('dialog').showModal();
  }
  function input(form,label,type='text',cfg={}) {
    const l=node('label',label);
    const v=node(type==='textarea'?'textarea':'input');
    if (type!=='textarea') v.type=type;
    Object.assign(v,{required:true},cfg);
    l.append(v); form.append(l); return v;
  }
  function select(form,label,choices) {
    const l=node('label',label), s=node('select');
    for (const [value,text] of choices) { const o=node('option',text);o.value=value;s.append(o); }
    l.append(s);form.append(l);return s;
  }
  function files(form,max,required=true) {
    const f=input(form,max===1?'Фото':'Фото · до '+max,'file',{accept:'image/jpeg,image/png,image/webp,image/gif',multiple:max>1,required});
    const label=f.parentElement;
    label.classList.add('photo-field');
    const picker=node('span','Прикрепить фото','photo-picker');
    label.append(picker);
    const previews=node('div',null,'photos');form.append(previews);
    let urls=[];
    const clear=()=>{urls.forEach(URL.revokeObjectURL);urls=[];};
    $('dialog').addEventListener('close',clear,{once:true});
    f.onchange=()=>{
      clear(); previews.replaceChildren();
      picker.textContent=f.files.length ? 'Выбрано фото: '+f.files.length : 'Прикрепить фото';
      f.setCustomValidity(f.files.length>max?'Слишком много фотографий.':'');
      for(const file of [...f.files].slice(0,max)){
        const img=node('img');img.src=URL.createObjectURL(file);urls.push(img.src);img.alt='Предпросмотр';previews.append(img);
      }
    };
    return f;
  }
  async function upload(field) {
    const urls=[];
    for (const file of field?.files || []) {
      const body=new FormData(); body.set('image',file);
      urls.push((await api('/api/upload/image?scope=rp','POST',body)).url);
    }
    return urls;
  }
  function postEditor(existing=null) {
    edit(existing?'Перенос мероприятия':isEvents?'Новое мероприятие':'Новое объявление', form=>{
      if (existing) {
        return { start:input(form,'Новое начало','datetime-local'), end:input(form,'Новое окончание','datetime-local') };
      }
      const d={};
      if(!isEvents) d.kind=select(form,'Категория',[['sale',labels.sale],['service',labels.service],['job',labels.job]]);
      d.title=input(form,'Название','text',{maxLength:90});
      d.description=input(form,'Описание','textarea',{maxLength:2500});
      d.org=select(form,'Опубликовать от имени',[['','Персонаж'],...settings.organizations.map(o=>[o.kind+':'+o.id,o.name])]);
      if(isEvents) {
        d.start=input(form,'Начало · местное время','datetime-local');
        d.end=input(form,'Окончание · местное время','datetime-local');
        d.location=input(form,'Место');
        if(settings.permissions.serverEvent) d.server=input(form,'Серверное RP','checkbox',{required:false});
      } else {
        const jobs=node('fieldset');
        d.pay=input(jobs,'Оплата','text',{required:false});
        d.schedule=input(jobs,'График','text',{required:false});
        d.requirements=input(jobs,'Требования','textarea',{required:false});
        d.eventId=select(jobs,'Событие из Афиши',[['','Без события'],...(settings.events || []).filter(post=>!post.closed_at && new Date(post.starts_at)>new Date()).map(post=>[post.id,post.title])]);
        form.append(jobs);jobs.hidden=true;
        d.kind.onchange=()=>{jobs.hidden=d.kind.value!=='job';};
      }
      return d;
    }, async d=>{
      if (existing) return api('/api/rp/posts/'+existing.id,'PATCH',{action:'reschedule',startsAt:new Date(d.start.value),endsAt:new Date(d.end.value)});
      const [orgKind,orgId]=d.org.value.split(':');
      await api('/api/rp/posts','POST',{kind:d.kind?.value || 'event',title:d.title.value,description:d.description.value,
        orgKind,orgId,startsAt:d.start && new Date(d.start.value),endsAt:d.end && new Date(d.end.value),
        location:d.location?.value,server:d.server?.checked,pay:d.pay?.value,schedule:d.schedule?.value,
        requirements:d.requirements?.value,eventId:d.eventId?.value});
    });
  }
  function postCard(p,event) {
    const card=node('article'), d=p.details;
    const source=p.org_name || p.author_name || 'Персонаж';
    card.append(node('h2',p.title),node('p',source+' · '+(d.server?'Серверное RP':labels[p.kind]),'meta'));
    if(event) {
      const status=p.closed_at?'Отменено':new Date(p.ends_at)<=new Date()?'Завершено':new Date(p.starts_at)<=new Date()?'Идёт':'Запланировано';
      card.append(node('p',status+' · '+dateText(p.starts_at)+' · '+d.location,'status'),
        node('p','Записались: '+p.participant_count,'meta'));
    } else if(p.closed_at) card.append(node('p','Закрыто','status'));
    card.append(node('p',p.description));
    if(p.kind==='job') for(const [key,label] of [['pay','Оплата'],['schedule','График'],['requirements','Требования']]){
      if(d[key]) card.append(node('p',label+' · '+d[key],'meta'));
    }
    const actions=actionRow(card);
    const owner=p.org_kind ? settings.organizations.some(o=>o.kind===p.org_kind && String(o.id)===String(p.org_id))
      : String(p.author_id)===String(settings.character.personaUserId);
    const moderator=event ? settings.permissions.serverEvent : settings.permissions.moderate;
    if(p.author_handle) actions.append(button('Написать',()=>{
      window.parent.postMessage({type:'rp-open-chat',handle:p.author_handle},location.origin);
    }));
    if(p.event_id) actions.append(button('Открыть событие',()=>{
      const url=new URL(location.href);url.search='?view=events&post='+p.event_id;location.href=url.href;
    }));
    if(event && !p.closed_at && p.participant_count) actions.append(button('Кто записался',async()=>{
      const {participants}=await api('/api/rp/events/'+p.id+'/participants');
      $('editor').replaceChildren(node('h2','Участники'),...participants.map(x=>node('p',x.full_name)));
      $('dialog').showModal();
    }));
    if(event && !p.closed_at && new Date(p.starts_at)>new Date()){
      const update=async (attending,remind)=>{await api('/api/rp/events/'+p.id+'/participation','PUT',{attending,remind});await load();};
      actions.append(button(p.attending?'Отменить запись':'Буду',()=>update(!p.attending,p.remind),'primary'),
        button(p.remind?'Отключить напоминание':'Напомнить',()=>update(p.attending,!p.remind)));
    }
    if(!p.closed_at && (moderator || (owner && !d.server))) {
      actions.append(button(event?'Отменить событие':'Закрыть',async ()=>{
        if(confirm(event?'Отменить мероприятие?':'Закрыть объявление?')){
          await api('/api/rp/posts/'+p.id,'PATCH',{action:'close'});await load();
        }
      }));
      if(event && new Date(p.ends_at)>new Date()) actions.append(button('Перенести',()=>postEditor(p)));
    }
    if(!p.closed_at && moderator) actions.append(button('Скрыть',()=>{
      edit('Скрыть публикацию',form=>input(form,'Причина','textarea',{maxLength:300}),
        why=>api('/api/rp/posts/'+p.id,'PATCH',{action:'hide',reason:why.value}));
    }));
    return card;
  }

  function applicationEditor(kind,vehicle) {
    const headings={vehicle:'Регистрация RP-авто',workshop:'Автомастерская · '+vehicle?.payload?.plate,
      license:'Лицензия на хранение и ношение',equipment:'ООС-регистрация снаряжения'};
    edit(headings[kind],form=>{
      const fields={};
      if(kind==='vehicle'){
        fields.name=input(form,'Модель авто');fields.plate=input(form,'Номер авто','text',{maxLength:14});
        fields.source=input(form,'Как получили авто','textarea');
        fields.modifications=input(form,'Уже установленные модификации','textarea',{required:false});
      } else if(kind==='workshop'){
        const mods=node('fieldset');mods.append(node('legend','Виды работ'));
        fields.types=['Тонировка','Шины','Броня','Другое'].map(v=>input(mods,v,'checkbox',{value:v,required:false}));
        form.append(mods);
        fields.description=input(form,'Что хотите изменить','textarea',{maxLength:1500});
      } else {
        fields.category=select(form,'Категория',Object.entries(settings.catalog.categories));
        fields.name=input(form,'Модель или название');
        fields.quantity=input(form,'Количество','number',{min:1,max:100,value:1});
        if(kind==='license'){
          const model=select(form,'Разрешённые на сервере модели',settings.catalog.weapons.map(v=>[v,v]));
          const toggle=()=>{const weapon=fields.category.value==='weapon';fields.name.parentElement.hidden=weapon;
            fields.name.required=!weapon;model.parentElement.hidden=!weapon;};
          fields.category.onchange=toggle;toggle();fields.model=model;
          fields.purpose=input(form,'Для чего нужна лицензия','textarea');
          for(const [key,label] of [['substances','Персонаж злоупотреблял психоактивными веществами?'],['convicted','Персонажа осуждали за насилие?'],['citizen','Персонаж является гражданином США?']]){
            fields[key]=select(form,label,[['','Выберите'],['true','Да'],['false','Нет']]);fields[key].required=true;
          }
        }else{
          fields.source=input(form,'Откуда предмет по RP','textarea');
          fields.date=input(form,'Когда получили','date');
          fields.evidence=input(form,'Игровые доказательства','textarea',{required:false});
        }
      }
      if(kind!=='license') fields.photos=files(form,kind==='vehicle'?1:8,kind==='vehicle');
      return fields;
    },async fields=>{
      const data={kind,vehicleId:vehicle?.id,photos:await upload(fields.photos)};
      for(const [key,field] of Object.entries(fields)){
        if(key==='types') data.types=field.filter(x=>x.checked).map(x=>x.value);
        else if(['substances','convicted','citizen'].includes(key)) data[key]=field.value==='true';
        else if(key!=='photos' && key!=='model') data[key]=field.value;
      }
      if(kind==='license' && data.category==='weapon') data.name=fields.model.value;
      await api('/api/rp/gov','POST',data);
    });
  }

  function applicationCard(r,review,all) {
    const card=node('article'), d=r.payload;
    card.append(node('h2',d.name || labels[r.kind]),
      node('p',labels[r.kind]+' · №'+r.id+' · '+labels[r.status],'status'));
    if(review) card.append(node('p',r.full_name+' · паспорт №'+r.passport_number,'meta'));
    if(r.reason) card.append(node('p',r.reason,'meta'));
    if(r.vehicle){
      card.append(node('h3','Автомобиль · '+r.vehicle.plate));
      appendDetails(card,r.vehicle);
      for(const mod of r.modifications || []) appendDetails(card,mod);
      card.append(node('h3','Заявленные работы'));
    }
    appendDetails(card,d);
    if(review && r.status==='pending') actionRow(card).append(
      button('Одобрить',async()=>{await api('/api/rp/admin/gov/'+r.id,'PATCH',{status:'approved'});await load();},'primary'),
      button('Отклонить',()=>edit('Причина отказа',f=>input(f,'Причина','textarea',{maxLength:300}),
        reason=>api('/api/rp/admin/gov/'+r.id,'PATCH',{status:'rejected',reason:reason.value}))));
    if(review && r.kind==='license' && r.status==='approved') actionRow(card).append(
      button('Отозвать',()=>edit('Отзыв лицензии',f=>input(f,'Причина','textarea',{maxLength:300}),
        reason=>api('/api/rp/admin/gov/'+r.id,'PATCH',{status:'revoked',reason:reason.value}))));
    if(!review && r.kind==='vehicle' && r.status==='approved'){
      const history=all.filter(item=>String(item.vehicle_id)===String(r.id));
      if(history.length) {
        const details=node('details');details.append(node('summary','История автомастерской'));
        for(const item of history) details.append(applicationCard(item,false,[]));
        card.append(details);
      }
      actionRow(card).append(button('Автомастерская',()=>applicationEditor('workshop',r),'primary'));
    }
    return card;
  }

  async function load() {
    const run=++generation;
    message('');
    objectUrls.splice(0).forEach(URL.revokeObjectURL);
    $('tools').replaceChildren();
    if(!search){
      search=node('input');search.type='search';search.placeholder='Поиск';search.setAttribute('aria-label','Поиск объявлений');
      search.onkeydown=e=>{if(e.key==='Enter') void load();};
    }
    try {
      let cards=[];
      if(isStats){
        const {stats}=await api('/api/admin/stats/me');
        const names={characters_approved:'Анкеты одобрены',characters_rejected:'Анкеты отклонены',factions_approved:'Фракции одобрены',
          factions_rejected:'Фракции отклонены',bans:'Баны',unbans:'Разбаны',balance_adds:'Начисления',balance_removes:'Списания',
          characters_deleted:'Удалено персонажей',factions_deleted:'Удалено фракций',total_actions:'Всего действий'};
        cards=Object.entries(stats).map(([k,v])=>node('article',`${names[k] || k} · ${v}`));
      } else if(isReview){
        tabs(['pending','approved','rejected','revoked'].map(k=>[k,labels[k]]));
        const [data,catalog]=await Promise.all([api('/api/rp/admin/gov?status='+tab),api('/api/rp/catalog')]);settings={catalog};
        cards=data.requests.map(r=>applicationCard(r,true,[]));
      } else if(isGov){
        if (section === 'equipment') tabs([]);
        else if (section === 'transfers' || section === 'invoices') tabs([['transfers','Передачи'],['invoices','Счета']]);
        else tabs([['vehicle','Мои авто'],['workshop','Автомастерская']]);
        if(tab==='invoices'){
          const [data,profile]=await Promise.all([api('/api/rp/invoices'), api('/api/rp/options')]);
          const businesses=profile.organizations.filter(o=>o.kind==='business');
          if(businesses.length) $('tools').append(button('Выставить счёт',()=>edit('Счёт за услуги',form=>({
            business:select(form,'Бизнес',businesses.map(x=>[x.id,x.name])),
            passport:input(form,'Паспорт получателя','number',{min:1,step:1}),
            amount:input(form,'Сумма в USD','number',{min:.01,max:9999999,step:.01}),
            purpose:input(form,'За что','textarea',{maxLength:350}),
          }),f=>api('/api/rp/invoices','POST',{businessId:f.business.value,passport:f.passport.value,amount:f.amount.value,purpose:f.purpose.value})),'primary'));
          const invoiceStatus={pending:'Ожидает оплаты',paid:'Оплачен',declined:'Отклонён',cancelled:'Отозван'};
          cards=data.invoices.map(invoice=>{
            const card=node('article');
            card.append(node('h2',invoice.business+' · $'+invoice.amount),node('p',invoiceStatus[invoice.state],'status'),node('p',invoice.purpose));
            if(invoice.state==='pending'){
              const act=action=>async()=>{await api('/api/rp/invoices/'+invoice.id,'PATCH',{action});await load();};
              const row=actionRow(card);
              if(String(invoice.payer_id)===String(data.personaUserId)){
                row.append(button('Оплатить',()=>confirm('Оплатить $'+invoice.amount+'?') && act('pay')(),'primary'),
                  button('Отклонить',act('decline')));
              }else row.append(button('Отозвать',act('cancel')));
            }
            return card;
          });
        } else if(tab==='transfers'){
          const data=await api('/api/rp/transfers');
          cards=data.transfers.map(t=>{
            const card=node('article'), sent=String(t.sender_id)===String(data.personaUserId);
            card.append(node('h2',t.organization || 'Организация удалена'),node('p',sent?'Исходящее предложение':'От '+t.sender_name,'meta'));
            const act=(action)=>async()=>{await api('/api/rp/transfers/'+t.id,'PATCH',{action});await load();};
            const row=actionRow(card);
            if(sent) row.append(button('Отозвать',act('cancel')));
            else row.append(button('Принять',act('accept'),'primary'),button('Отклонить',act('decline')));
            return card;
          });
        } else {
          const [{requests},catalog]=await Promise.all([api('/api/rp/gov'),api('/api/rp/catalog')]);settings={catalog};
          if(tab==='vehicle') $('tools').append(button('Зарегистрировать авто',()=>applicationEditor('vehicle'),'primary'));
          if(tab==='equipment') $('tools').append(button('Подать на лицензию',()=>applicationEditor('license'),'primary'),
            button('Подать ООС-заявку',()=>applicationEditor('equipment')));
          cards=requests.filter(r=>tab==='equipment' ? ['equipment','license'].includes(r.kind) :
            r.kind==='vehicle' && (tab!=='workshop' || r.status==='approved')).map(r=>applicationCard(r,false,requests));
        }
      }else{
        const link=new URLSearchParams(location.search).get('post');
        selectedPost=selectedPost===undefined?link:selectedPost;
        if(!isEvents) tabs([['','Все'],['job',labels.job],['service',labels.service],['sale',labels.sale]]);
        const params=new URLSearchParams({view:isEvents?'events':'ads',category:tab,q:search.value});
        if(selectedPost) params.set('id',selectedPost);
        const [profile,{posts},events] = await Promise.all([api('/api/rp/options'),api('/api/rp/posts?'+params.toString()),
          !isEvents ? api('/api/rp/posts?view=events') : null]);
        if(run!==generation)return;
        settings={...profile,events:events?.posts};
        if(!isEvents) $('tools').append(search,button('Найти',load));
        if(selectedPost) $('tools').append(button('Вся афиша',()=>{selectedPost=null;return load();}));
        $('tools').append(button(isEvents?'Создать событие':'Разместить',()=>postEditor(),'primary'));
        cards=posts.map(p=>postCard(p,isEvents));
      }
      if(run===generation) $('list').replaceChildren(...(cards.length?cards:[node('p', tab === 'workshop' ? 'После одобрения регистрации здесь можно выбрать машину и подать заявку на работы.' : tab === 'vehicle' ? 'У персонажа ещё нет зарегистрированных автомобилей.' : isEvents ? 'Запланированных событий пока нет.' : 'Записей пока нет.', 'empty')]));
    } catch(err) {
      if(run===generation) {message(describe(err));$('list').replaceChildren();$('tools').append(button('Повторить',load));}
    }
  }
  window.addEventListener('message',event=>{
    if(event.origin===location.origin && event.source===window.parent && event.data?.type==='app-opened') void load();
  });
  void load();
})();
