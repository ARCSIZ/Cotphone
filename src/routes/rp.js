const express = require('express');
const { randomBytes } = require('crypto');
const { pool, query } = require('../db/pool');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { atLeast } = require('../roles');
const { categories, weapons } = require('../rpCatalog');

const router = express.Router();
router.use(requireAuth);
const clean = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const id = (value) => /^[1-9]\d{0,14}$/.test(String(value)) ? Number(value) : null;
const fail = (status, code) => { throw Object.assign(new Error(code), { rpStatus: status }); };

function endpoint(handler) {
  return async (req, res, next) => {
    try { res.json(await handler(req)); }
    catch (err) {
      if (err.rpStatus) return res.status(err.rpStatus).json({ error: err.message });
      if (err.code === '55P03' || err.code === '40P01') return res.status(409).json({ error: 'please_retry' });
      if (err.code === '23505') return res.status(409).json({ error: 'duplicate' });
      next(err);
    }
  };
}

async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client.query.bind(client));
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

const tables = {
  business: ['businesses', 'business_members', 'business_id'],
  faction: ['factions', 'faction_members', 'faction_id'],
  crime_faction: ['crime_factions', 'crime_faction_members', 'faction_id'],
  crime_business: ['crime_businesses', 'crime_business_members', 'business_id'],
};

async function activeCharacter(req) {
  const active = await require('../personas').resolveActive(req.user.accountId);
  if (!active.personaUserId || active.locked) fail(403, 'character_locked');
  return active.character;
}

const orgName = "COALESCE(b.name, f.name)";
const postSelect = `SELECT p.*, g.full_name AS author_name, t.handle AS author_handle,
     ${orgName} AS org_name, COALESCE(r.attending,false) AS attending,
     COALESCE(r.remind,false) AS remind,
     (SELECT count(*)::int FROM rp_event_participants q WHERE q.event_id=p.id AND q.attending) AS participant_count
   FROM rp_posts p
   LEFT JOIN businesses b ON p.org_kind='business' AND b.id=p.org_id
   LEFT JOIN factions f ON p.org_kind='faction' AND f.id=p.org_id
   LEFT JOIN LATERAL (SELECT full_name FROM gov_applications
     WHERE persona_user_id=p.author_id AND status='approved' AND deleted_at IS NULL
     ORDER BY id DESC LIMIT 1) g ON true
   LEFT JOIN tg_profiles t ON t.user_id=p.author_id AND t.onboarded=true
   LEFT JOIN rp_event_participants r ON r.event_id=p.id AND r.persona_id=$1`;

async function options(req) {
  const character = await activeCharacter(req);
  const { rows } = await query(`SELECT 'business' AS kind,id,name FROM businesses WHERE owner_id=$1 AND status='approved'
    UNION ALL SELECT 'faction',id,name FROM factions WHERE owner_id=$1 AND status='approved'`, [character.personaUserId]);
  return { character, organizations: rows, permissions: {
    moderate: atLeast(req.user.role, 'admin'), serverEvent: atLeast(req.user.role, 'curator'),
    review: atLeast(req.user.role, 'reviewer'),
  } };
}

router.get('/options', endpoint(options));
router.get('/catalog', endpoint(() => ({ categories, weapons })));

router.get('/media/:file', async (req, res, next) => {
  try {
    const file = /^(\d{1,15})\.(jpg|png|webp|gif)$/.exec(req.params.file);
    if (!file) return res.sendStatus(404);
    const { rows:[asset] } = await query(`SELECT data,mime_type FROM uploads
      WHERE id=$1 AND private_rp=true AND (owner_id=$2 OR $3::boolean)`,
      [file[1],req.user.accountId,atLeast(req.user.role,'reviewer')]);
    if (!asset) return res.sendStatus(404);
    res.set('Cache-Control','private, no-store');
    res.set('X-Content-Type-Options','nosniff');
    res.type(asset.mime_type).send(asset.data);
  } catch (err) { next(err); }
});

router.get('/posts', endpoint(async (req) => {
  const character = await activeCharacter(req);
  const event = req.query.view === 'events';
  const filter = clean(req.query.category, 12);
  const { rows } = await query(`${postSelect}
    WHERE p.hidden_at IS NULL AND ((p.kind='event')=$2)
    AND ($3='' OR p.kind=$3)
    AND ($4='' OR concat_ws(' ',p.title,p.description,${orgName},g.full_name) ILIKE '%'||$4||'%')
    AND ($5::bigint IS NULL OR p.id=$5)
    AND (p.author_id=$1 OR (p.kind='event' AND p.starts_at > now()-interval '7 days')
      OR (p.kind<>'event' AND p.closed_at IS NULL AND p.created_at > now()-interval '7 days'))
    ORDER BY CASE WHEN p.starts_at>=now() THEN 0 WHEN p.starts_at IS NULL THEN 0 ELSE 1 END,
      CASE WHEN p.starts_at>=now() THEN p.starts_at END, p.created_at DESC LIMIT 100`,
    [character.personaUserId, event, filter, clean(req.query.q), id(req.query.id)]);
  return { posts: rows };
}));

router.post('/posts', endpoint(async (req) => {
  const character = await activeCharacter(req);
  const body = req.body || {};
  const kind = body.kind;
  const title = clean(body.title, 90), description = clean(body.description, 2500);
  if (!['sale','service','job','event'].includes(kind) || !title || !description) fail(400,'invalid_post');
  const server = kind === 'event' && body.server === true;
  if (server && !atLeast(req.user.role, 'curator')) fail(403, 'insufficient_role');
  const org = ['business','faction'].includes(body.orgKind) ? body.orgKind : null;
  const orgId = id(body.orgId);
  if (body.orgKind && !org) fail(400,'invalid_organization');
  const starts = kind === 'event' && new Date(body.startsAt);
  const ends = kind === 'event' && new Date(body.endsAt);
  const location = clean(body.location);
  if (kind === 'event' && (!(starts > new Date()) || !(ends > starts) || !location)) fail(400,'invalid_schedule');
  const link = kind === 'job' ? id(body.eventId) : null;
  const details = kind === 'event' ? { location, server } : kind === 'job'
    ? { pay: clean(body.pay), schedule: clean(body.schedule), requirements: clean(body.requirements, 600) } : {};
  return tx(async (run) => {
    if (org) {
      const { rows } = await run(`SELECT id FROM ${tables[org][0]} WHERE id=$1 AND owner_id=$2 AND status='approved' FOR SHARE`,
        [orgId, character.personaUserId]);
      if (!rows.length) fail(403,'organization_owner_required');
    }
    await run('SELECT id FROM users WHERE id=$1 FOR UPDATE', [character.personaUserId]);
    const count = await run(`SELECT count(*)::int AS n FROM rp_posts WHERE author_id=$1 AND hidden_at IS NULL
      AND closed_at IS NULL AND CASE WHEN kind='event' THEN ends_at>now() ELSE created_at>now()-interval '7 days' END`, [character.personaUserId]);
    if (count.rows[0].n >= 10) fail(409,'post_limit');
    if (link) {
      const {rows} = await run(`SELECT id FROM rp_posts WHERE id=$1 AND kind='event' AND closed_at IS NULL AND hidden_at IS NULL
         AND starts_at>now() AND (author_id=$2 OR (org_kind=$3 AND org_id=$4))`, [link, character.personaUserId, org, orgId]);
      if (!rows.length) fail(400,'invalid_event_link');
    }
    const { rows } = await run(`INSERT INTO rp_posts(kind,title,description,details,author_id,org_kind,org_id,starts_at,ends_at,event_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [kind,title,description,details,character.personaUserId,org,orgId,starts || null,ends || null,link]);
    return rows[0];
  });
}));

router.patch('/posts/:id', endpoint(async (req) => {
  const active = await require('../personas').resolveActive(req.user.accountId);
  return tx(async (run) => {
    const { rows: [post] } = await run('SELECT * FROM rp_posts WHERE id=$1 FOR UPDATE', [id(req.params.id)]);
    if (!post || post.hidden_at || post.closed_at) fail(404,'not_found');
    const action = req.body?.action;
    const event = post.kind === 'event';
    const server = post.details.server === true;
    const moderation = atLeast(req.user.role, event ? 'curator' : 'admin');
    let owner = String(post.author_id) === String(active.personaUserId);
    if (post.org_kind && Object.hasOwn(tables,post.org_kind)) {
      const result = await run(`SELECT owner_id FROM ${tables[post.org_kind][0]} WHERE id=$1 AND status='approved' FOR SHARE`, [post.org_id]);
      owner = String(result.rows[0]?.owner_id) === String(active.personaUserId);
    }
    if (action === 'hide' ? !moderation : (!moderation && (server || !owner))) fail(403,'insufficient_role');
    if (action === 'hide' || action === 'close') {
      const reason = clean(req.body.reason, 300);
      if (action === 'hide' && !reason) fail(400,'reason_required');
      const column = action === 'hide' ? 'hidden_at' : 'closed_at';
      await run(`UPDATE rp_posts SET ${column}=now() WHERE id=$1`,[post.id]);
      if (action === 'hide') {
        await run('INSERT INTO admin_action_log(actor_id,target_id,action,details) VALUES ($1,$2,$3,$4)',
          [req.user.uid,post.author_id,'rp_post_hide',{ postId: post.id, reason }]);
        await run('INSERT INTO rp_event_notices(persona_id,title,body) VALUES ($1,$2,$3)',
          [post.author_id,'Публикация скрыта',reason]);
      }
      if (event) await noticeParticipants(run, post.id, 'Мероприятие отменено', post.title);
    } else if (action === 'reschedule' && event) {
      const start = new Date(req.body.startsAt), end = new Date(req.body.endsAt);
      if (!(start > new Date()) || !(end > start) || new Date(post.ends_at) <= new Date()) fail(400,'invalid_schedule');
      await run('UPDATE rp_posts SET starts_at=$2,ends_at=$3 WHERE id=$1',[post.id,start,end]);
      await run('UPDATE rp_event_participants SET reminded_at=NULL WHERE event_id=$1',[post.id]);
      await noticeParticipants(run, post.id, 'Мероприятие перенесено',
        post.title + ' · ' + start.toLocaleString('ru-RU',{ timeZone:'Europe/Kyiv' }) + ' (Киев)');
    } else fail(400,'invalid_action');
    return { ok:true };
  });
}));

function noticeParticipants(run, eventId, title, body) {
  return run(`INSERT INTO rp_event_notices(persona_id,title,body)
    SELECT persona_id,$2,$3 FROM rp_event_participants WHERE event_id=$1 AND (attending OR remind)`,[eventId,title,body]);
}

router.put('/events/:id/participation', endpoint(async (req) => {
  const character = await activeCharacter(req);
  return tx(async (run) => {
    const { rows } = await run(`SELECT id FROM rp_posts WHERE id=$1 AND kind='event' AND starts_at>now()
      AND closed_at IS NULL AND hidden_at IS NULL FOR SHARE`,[id(req.params.id)]);
    if (!rows.length) fail(409,'event_closed');
    await run(`INSERT INTO rp_event_participants(event_id,persona_id,attending,remind) VALUES($1,$2,$3,$4)
      ON CONFLICT(event_id,persona_id) DO UPDATE SET attending=excluded.attending,remind=excluded.remind`,
    [rows[0].id,character.personaUserId,req.body?.attending===true,req.body?.remind===true]);
    return { ok:true };
  });
}));

router.get('/events/:id/participants', endpoint(async (req) => {
  await activeCharacter(req);
  const { rows } = await query(`SELECT g.full_name FROM rp_event_participants r
    JOIN rp_posts p ON p.id=r.event_id AND p.kind='event' AND p.hidden_at IS NULL AND p.closed_at IS NULL
    JOIN gov_applications g ON g.persona_user_id=r.persona_id AND g.status='approved' AND g.deleted_at IS NULL
    WHERE r.event_id=$1 AND r.attending ORDER BY g.full_name LIMIT 100`, [id(req.params.id)]);
  return { participants: rows };
}));

router.get('/invoices', endpoint(async (req) => {
  const { personaUserId } = await activeCharacter(req);
  const { rows } = await query(`SELECT i.*,b.name AS business FROM rp_invoices i JOIN businesses b ON b.id=i.business_id
    WHERE i.payer_id=$1 OR b.owner_id=$1 ORDER BY i.id DESC LIMIT 100`,[personaUserId]);
  return { invoices: rows, personaUserId };
}));

router.post('/invoices', endpoint(async (req) => {
  const { personaUserId } = await activeCharacter(req);
  const businessId = id(req.body?.businessId), passport = id(req.body?.passport);
  const amount = clean(String(req.body?.amount ?? ''),20);
  const purpose = clean(req.body?.purpose,350);
  if (!businessId || !passport || !/^\d{1,7}(\.\d{1,2})?$/.test(amount) || Number(amount)<=0 || !purpose) fail(400,'invalid_invoice');
  return tx(async (run) => {
    const { rows:[business] } = await run("SELECT name FROM businesses WHERE id=$1 AND owner_id=$2 AND status='approved' FOR UPDATE",
      [businessId,personaUserId]);
    if (!business) fail(403,'organization_owner_required');
    const { rows:[payer] } = await run(`SELECT persona_user_id FROM gov_applications WHERE passport_number=$1
      AND status='approved' AND deleted_at IS NULL AND persona_user_id IS NOT NULL`,[passport]);
    if (!payer || String(payer.persona_user_id)===String(personaUserId)) fail(400,'invalid_recipient');
    const { rows:[count] } = await run("SELECT count(*)::int AS n FROM rp_invoices WHERE business_id=$1 AND state='pending'",[businessId]);
    if (count.n >= 30) fail(409,'invoice_limit');
    const { rows:[invoice] } = await run(`INSERT INTO rp_invoices(business_id,issuer_id,payer_id,amount,purpose)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`,[businessId,personaUserId,payer.persona_user_id,amount,purpose]);
    await run('INSERT INTO rp_event_notices(persona_id,title,body) VALUES($1,$2,$3)',
      [payer.persona_user_id,'Новый счёт',business.name+' · $'+amount+' · «Счета» в USA.gov']);
    return invoice;
  });
}));

router.patch('/invoices/:id', endpoint(async (req) => {
  const { personaUserId } = await activeCharacter(req);
  const action = req.body?.action;
  if (!['pay','decline','cancel'].includes(action)) fail(400,'invalid_action');
  return tx(async (run) => {
    const { rows:[invoice] } = await run("SELECT * FROM rp_invoices WHERE id=$1 AND state='pending' FOR UPDATE",[id(req.params.id)]);
    if (!invoice) fail(409,'invoice_closed');
    if (action==='cancel') {
      const {rows} = await run('SELECT id FROM businesses WHERE id=$1 AND owner_id=$2 FOR SHARE',[invoice.business_id,personaUserId]);
      if (!rows.length) fail(403,'organization_owner_required');
    } else if (String(invoice.payer_id)!==String(personaUserId)) fail(403,'insufficient_role');
    if (action==='pay') {
      const business = await run(`UPDATE businesses SET balance=balance+$2
        WHERE id=$1 AND status='approved' RETURNING owner_id`,[invoice.business_id,invoice.amount]);
      if (!business.rows.length) fail(409,'organization_changed');
      const debit = await run(`UPDATE wallets SET usd_balance=usd_balance-$2 WHERE user_id=$1 AND usd_balance >= $2 RETURNING user_id`,
        [personaUserId,invoice.amount]);
      if (!debit.rows.length) fail(409,'insufficient_funds');
      const note = 'Счёт №'+invoice.id+' · '+invoice.purpose;
      await run(`INSERT INTO wallet_transactions(user_id,kind,asset,amount,note,tx_hash) VALUES($1,'transfer_out','USD',$2,$3,$4)`,
        [personaUserId,invoice.amount,note,'0x'+randomBytes(32).toString('hex')]);
      await run(`INSERT INTO business_transactions(business_id,user_id,kind,amount,note) VALUES($1,$2,'deposit',$3,$4)`,
        [invoice.business_id,personaUserId,invoice.amount,note]);
      await run('INSERT INTO rp_event_notices(persona_id,title,body) VALUES($1,$2,$3)',
        [business.rows[0].owner_id,'Счёт оплачен',note]);
    }
    await run('UPDATE rp_invoices SET state=$2 WHERE id=$1',[invoice.id,{pay:'paid',decline:'declined',cancel:'cancelled'}[action]]);
    return { ok:true };
  });
}));

const workshopTypes = ['Тонировка','Шины','Броня','Другое'];
router.get('/gov', endpoint(async (req) => {
  const character = await activeCharacter(req);
  const { rows } = await query(`SELECT * FROM rp_requests WHERE character_id=$1 ORDER BY id DESC LIMIT 300`,[character.id]);
  return { character, requests: rows };
}));

async function uploadIds(owner, uploads, min, max) {
  if (!Array.isArray(uploads) || uploads.length < min || uploads.length > max) fail(400,'invalid_photos');
  const ids = uploads.map(path => typeof path === 'string' && /^\/api\/rp\/media\/([1-9]\d{0,14})\.(jpg|png|webp|gif)$/.exec(path)?.[1]);
  if (ids.some(value => !value) || new Set(ids).size !== uploads.length) fail(400,'invalid_photos');
  const result = await query(`SELECT id,mime_type FROM uploads WHERE owner_id=$1 AND id=ANY($2::bigint[]) AND private_rp=true
    AND mime_type IN ('image/jpeg','image/png','image/webp','image/gif')`,[owner,ids]);
  const ext = { 'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif' };
  if (result.rows.length !== ids.length) fail(400,'invalid_photos');
  return result.rows.map(row => '/api/rp/media/' + row.id + '.' + ext[row.mime_type]);
}

router.post('/gov', endpoint(async (req) => {
  const character = await activeCharacter(req);
  const b = req.body || {};
  const kind = b.kind;
  let payload, vehicleId = null;
  if (kind === 'vehicle') {
    const plate = clean(b.plate, 14).toUpperCase();
    const name = clean(b.name, 80), source = clean(b.source, 400);
    if (!/^[\p{L}\d][\p{L}\d -]{0,13}$/u.test(plate) || !name || !source) fail(400,'invalid_vehicle');
    const photos = await uploadIds(req.user.accountId,b.photos,1,1);
    payload = { plate,name,source,modifications:clean(b.modifications,800),photos };
  } else if (kind === 'workshop') {
    const types = Array.isArray(b.types) ? [...new Set(b.types)] : [];
    const description = clean(b.description,1500);
    vehicleId = id(b.vehicleId);
    if (!vehicleId || !types.length || types.some(x => !workshopTypes.includes(x)) || !description) fail(400,'invalid_workshop');
    const { rows } = await query(`SELECT id FROM rp_requests WHERE id=$1 AND character_id=$2 AND kind='vehicle' AND status='approved'`,[vehicleId,character.id]);
    if (!rows.length) fail(404,'vehicle_not_found');
    payload = { types,description,photos:await uploadIds(req.user.accountId,b.photos,0,8) };
  } else if (kind === 'license' || kind === 'equipment') {
    const category = b.category, name = clean(b.name,100), quantity = Number(b.quantity);
    if (!Object.hasOwn(categories,category) || !name || !Number.isInteger(quantity) || quantity<1 || quantity>100) fail(400,'invalid_equipment');
    if (kind==='license') {
      const purpose = clean(b.purpose,1000);
      if (!purpose || (category==='weapon' && !weapons.includes(name)) ||
          !['substances','convicted','citizen'].every(x => typeof b[x] === 'boolean')) fail(400,'invalid_license');
      payload = { category,name,quantity,purpose,substances:b.substances,convicted:b.convicted,citizen:b.citizen };
    } else {
      const source = clean(b.source,800), date = clean(b.date,10), evidence = clean(b.evidence,1000);
      const parsed = new Date(date);
      if (!source || !/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(parsed) ||
          parsed.toISOString().slice(0,10)!==date || parsed>Date.now()) fail(400,'invalid_equipment');
      const photos = await uploadIds(req.user.accountId,b.photos,evidence ? 0 : 1,8);
      payload = { category,name,quantity,source,date,evidence,photos };
    }
  } else fail(400,'invalid_application');
  if (kind==='vehicle' || kind==='license') {
    const {rows:[row]} = await query('SELECT form_data FROM gov_applications WHERE id=$1',[character.id]);
    const dob = row?.form_data?.birthDate;
    const date = new Date(dob);
    if (typeof dob !== 'string' || isNaN(date) || date > Date.now()) fail(409,'character_birth_date_required');
    const today = new Date().toISOString().slice(0,10);
    payload.age = Number(today.slice(0,4))-Number(dob.slice(0,4))-(today.slice(5)<dob.slice(5)?1:0);
    payload.ownerName = character.fullName;
  }
  return tx(async (run) => {
    await run('SELECT id FROM gov_applications WHERE id=$1 FOR UPDATE',[character.id]);
    const { rows:[pending] } = await run("SELECT count(*)::int AS n FROM rp_requests WHERE character_id=$1 AND status='pending'",[character.id]);
    if (pending.n >= 15) fail(409,'application_limit');
    const { rows } = await run(`INSERT INTO rp_requests(kind,character_id,vehicle_id,payload) VALUES($1,$2,$3,$4) RETURNING id`,
      [kind,character.id,vehicleId,payload]);
    return rows[0];
  });
}));

router.get('/admin/gov', requireAdmin, endpoint(async (req) => {
  const status = ['approved','rejected','revoked'].includes(req.query.status) ? req.query.status : 'pending';
  const { rows } = await query(`SELECT r.*,g.full_name,g.passport_number, v.payload AS vehicle,
    (SELECT jsonb_agg(w.payload ORDER BY w.id) FROM rp_requests w WHERE w.vehicle_id=v.id AND w.status='approved') AS modifications
    FROM rp_requests r JOIN gov_applications g ON g.id=r.character_id
    LEFT JOIN rp_requests v ON v.id=r.vehicle_id
    WHERE r.status=$1 ORDER BY r.id DESC LIMIT 150`,[status]);
  return { requests:rows };
}));

router.patch('/admin/gov/:id', requireAdmin, endpoint(async (req) => {
  const status = req.body?.status;
  const reason = clean(req.body?.reason,300);
  if (!['approved','rejected','revoked'].includes(status) || (status!=='approved' && !reason)) fail(400,'invalid_decision');
  return tx(async (run) => {
    const { rows:[r] } = await run(`UPDATE rp_requests SET status=$2,reason=$3,reviewed_by=$4,reviewed_at=now()
      WHERE id=$1 AND (($2 IN ('approved','rejected') AND status='pending')
        OR ($2='revoked' AND status='approved' AND kind='license'))
      RETURNING id,character_id,kind`,[id(req.params.id),status,reason || null,req.user.uid]);
    if (!r) fail(409,'already_reviewed');
    await run('INSERT INTO admin_action_log(actor_id,target_id,action,details) VALUES ($1,NULL,$2,$3)',
      [req.user.uid,'rp_application_review',{ id:r.id, kind:r.kind,status,reason }]);
    await run(`INSERT INTO rp_event_notices(persona_id,title,body)
      SELECT persona_user_id,$2,$3 FROM gov_applications WHERE id=$1 AND persona_user_id IS NOT NULL`,
    [r.character_id,'Решение по заявке USA.gov',`Заявка №${r.id}: ${({approved:'одобрена', rejected:'отклонена', revoked:'лицензия отозвана'})[status]}${reason?' · '+reason:''}`]);
    return { ok:true };
  });
}));

router.get('/transfers', endpoint(async (req) => {
  const { personaUserId } = await activeCharacter(req);
  const { rows } = await query(`SELECT t.*, g.full_name AS sender_name, g.passport_number AS sender_passport,
      COALESCE(b.name,f.name,cf.name,cb.name) AS organization
    FROM rp_org_transfers t
    LEFT JOIN LATERAL (SELECT full_name,passport_number FROM gov_applications WHERE persona_user_id=t.sender_id
      AND status='approved' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1) g ON true
    LEFT JOIN businesses b ON t.org_kind='business' AND b.id=t.org_id
    LEFT JOIN factions f ON t.org_kind='faction' AND f.id=t.org_id
    LEFT JOIN crime_factions cf ON t.org_kind='crime_faction' AND cf.id=t.org_id
    LEFT JOIN crime_businesses cb ON t.org_kind='crime_business' AND cb.id=t.org_id
    WHERE t.state='pending' AND t.created_at > now()-interval '7 days'
    AND (t.sender_id=$1 OR t.recipient_id=$1) ORDER BY t.id DESC LIMIT 100`,[personaUserId]);
  return { transfers: rows, personaUserId };
}));

router.post('/transfers', endpoint(async (req) => {
  const { personaUserId } = await activeCharacter(req);
  const { kind } = req.body || {};
  const orgId = id(req.body?.orgId), passport = id(req.body?.passport);
  if (!Object.hasOwn(tables,kind) || !orgId || !passport) fail(400,'invalid_transfer');
  return tx(async (run) => {
    const {rows:[organization]} = await run(`SELECT * FROM ${tables[kind][0]} WHERE id=$1 AND owner_id=$2 AND status='approved' FOR UPDATE`,[orgId,personaUserId]);
    if (!organization) fail(403,'organization_owner_required');
    const {rows:[recipient]} = await run(`SELECT g.persona_user_id FROM gov_applications g JOIN users u ON u.id=g.persona_user_id
       JOIN users a ON a.id=COALESCE(u.owner_user_id,u.id)
       WHERE g.passport_number=$1 AND g.status='approved' AND g.deleted_at IS NULL AND NOT a.is_banned`,[passport]);
    if (!recipient || String(recipient.persona_user_id)===String(personaUserId)) fail(400,'invalid_recipient');
    await run(`UPDATE rp_org_transfers SET state='cancelled' WHERE org_kind=$1 AND org_id=$2 AND state='pending'
      AND (sender_id<>$3 OR created_at<=now()-interval '7 days')`,[kind,orgId,personaUserId]);
    const { rows } = await run(`INSERT INTO rp_org_transfers(org_kind,org_id,sender_id,recipient_id)
      VALUES($1,$2,$3,$4) RETURNING id`,[kind,orgId,personaUserId,recipient.persona_user_id]);
    await run('INSERT INTO rp_event_notices(persona_id,title,body) VALUES($1,$2,$3)',
      [recipient.persona_user_id,'Предложение передачи',organization.name+' · откройте раздел «Передачи» в USA.gov']);
    return rows[0];
  });
}));

router.patch('/transfers/:id', endpoint(async (req) => {
  const { personaUserId, fullName } = await activeCharacter(req);
  const action = req.body?.action;
  if (!['accept','decline','cancel'].includes(action)) fail(400,'invalid_action');
  return tx(async (run) => {
    const { rows:[transfer] } = await run(`SELECT * FROM rp_org_transfers WHERE id=$1 AND state='pending'
      AND created_at>now()-interval '7 days'`,[id(req.params.id)]);
    if (!transfer || String(transfer[action==='cancel'?'sender_id':'recipient_id'])!==String(personaUserId)) fail(404,'not_found');
    const [table,members,key] = tables[transfer.org_kind];
    const { rows:[org] } = await run(`SELECT * FROM ${table} WHERE id=$1 FOR UPDATE`,[transfer.org_id]);
    const { rows:[pending] } = await run("SELECT state FROM rp_org_transfers WHERE id=$1 FOR UPDATE",[transfer.id]);
    if (pending?.state !== 'pending') fail(409,'transfer_changed');
    if (action==='accept') {
      if (org?.status!=='approved' || String(org.owner_id)!==String(transfer.sender_id)) fail(409,'organization_changed');
      const {rows:[person]} = await run('SELECT COALESCE(owner_user_id,id) AS account FROM users WHERE id=$1',[personaUserId]);
      await run('SELECT id FROM users WHERE id=$1 FOR UPDATE',[person.account]);
      if (transfer.org_kind.endsWith('business')) {
        await run('LOCK TABLE businesses,business_members,crime_businesses,crime_business_members IN SHARE ROW EXCLUSIVE MODE NOWAIT');
      } else {
        await run(`LOCK TABLE ${table},${members} IN SHARE ROW EXCLUSIVE MODE NOWAIT`);
      }
      const {rows:[membership]} = await run(`SELECT role FROM ${members} WHERE ${key}=$1 AND user_id=$2`,[org.id,personaUserId]);
      const limits = require('../limits');
      if (transfer.org_kind.endsWith('business') && !membership && !(await limits.canHoldAnotherBusiness(personaUserId,{run}))) fail(409,'organization_limit');
      if (transfer.org_kind==='faction') {
        if ((!membership && await limits.factionMemberships(personaUserId,run)>=limits.FACTION_MEMBER_PER_CHARACTER) ||
            await limits.factionsOwnedByAccount(personaUserId,{excludeFactionId:org.id, run})>=limits.FACTION_OWN_PER_ACCOUNT) fail(409,'organization_limit');
      }
      if (transfer.org_kind==='crime_faction') {
        const { rows } = await run(`SELECT id FROM crime_factions WHERE owner_id=$1
          AND id<>$2 AND status IN ('pending','approved')`,[personaUserId,org.id]);
        if (rows.length) fail(409,'organization_limit');
      }
      if (transfer.org_kind === 'business') {
        await run('UPDATE businesses SET owner_id=$2,character_name=$3 WHERE id=$1',[org.id,personaUserId,fullName]);
      } else {
        await run(`UPDATE ${table} SET owner_id=$2 WHERE id=$1`,[org.id,personaUserId]);
      }
      await run(`UPDATE ${members} SET role='member' WHERE ${key}=$1 AND user_id=$2`,[org.id,org.owner_id]);
      await run(`INSERT INTO ${members}(${key},user_id,role) VALUES($1,$2,'owner')
        ON CONFLICT(${key},user_id) DO UPDATE SET role='owner'`,[org.id,personaUserId]);
      await run('INSERT INTO admin_action_log(actor_id,target_id,action,details) VALUES($1,$2,$3,$4)',
        [req.user.uid,transfer.sender_id,'rp_ownership_transfer',{ kind:transfer.org_kind, organizationId:org.id, newOwner:personaUserId }]);
    }
    await run('UPDATE rp_org_transfers SET state=$2 WHERE id=$1',
      [transfer.id,{accept:'accepted',decline:'declined',cancel:'cancelled'}[action]]);
    return {ok:true};
  });
}));

function startNotices() {
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      await query(`WITH due AS (
        UPDATE rp_event_participants r SET reminded_at=now() FROM rp_posts p
        WHERE r.event_id=p.id AND r.remind AND r.reminded_at IS NULL AND p.kind='event'
          AND p.closed_at IS NULL AND p.hidden_at IS NULL AND p.starts_at>now()
          AND p.starts_at<=now()+interval '30 minutes' RETURNING r.persona_id,p.title,p.starts_at
      ) INSERT INTO rp_event_notices(persona_id,title,body)
        SELECT persona_id,'Скоро мероприятие',title FROM due`);
      const { rows } = await query('SELECT * FROM rp_event_notices ORDER BY id LIMIT 50');
      const { deliver } = require('../phoneNotify');
      for (const notice of rows) {
        const plain = String(notice.title+'\n'+notice.body).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
        const sent = await deliver({userId:notice.persona_id,category:'system',app:'system',
          title:notice.title,body:notice.body,botText:plain});
        if (sent) await query('DELETE FROM rp_event_notices WHERE id=$1',[notice.id]);
      }
    } catch (err) {
      console.error('[rp/notifications]',err.message);
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(tick,30_000);
  timer.unref();
  void tick();
}

module.exports = {router,startNotices};
