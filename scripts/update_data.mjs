// 智投素材排行榜数据自动更新脚本
// 用法：COOKIE="shiroCookie=xxxx" node scripts/update_data.mjs
// 逻辑与智投页面同口径：一次请求 plineForm=xmtplay,cltplay，服务端聚合两线数值；
// 另拉两条单线的素材 ID 集合，用于标记跨线素材（_bothLines）。
// 可调参数（环境变量）：COOKIE / MIN_CONSUME(默认500) / PLINES(默认xmtplay,cltplay)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://market.wuread.cn/market-admin/material/rankings/listNoCount';
const LIMIT = 100;
const PAGE_GAP_MS = 1500;
const MAX_RETRY = 4;
const MIN_CONSUME = Number(process.env.MIN_CONSUME) || 500;
const PLINES = process.env.PLINES || 'xmtplay,cltplay';
const BIZ_LABEL = '两业务线合并';
const LINE_LABELS = { xmtplay: '新媒体-短剧', cltplay: '客户端-付费短剧' };

function getCookie() {
  if (process.env.COOKIE && process.env.COOKIE.trim()) return process.env.COOKIE.trim();
  const f = path.join(ROOT, 'cookie.txt');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  console.error('缺少 Cookie：请设置环境变量 COOKIE，或在仓库根目录放 cookie.txt（内容如 shiroCookie=xxxx）');
  process.exit(1);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function page(pline, offset) {
  const body = new URLSearchParams({
    bookId: '', plineForm: pline, media: '', materialDirection: '', canUse: '',
    rankingsType: 'consume', isStarTask: '', auditStatus: '', uploaderId: '',
    director: '', payFlag: '', ids: '', materialName: '', filterMaterialName: '',
    consumeMin: '', consumeMax: '', rejectCondition: '', labelCondition: '',
    filterLabelCondition: '', offset: String(offset), limit: String(LIMIT), order: 'desc'
  }).toString();
  let lastErr;
  for (let i = 0; i < MAX_RETRY; i++) {
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Requested-With': 'XMLHttpRequest',
          'Origin': 'https://market.wuread.cn',
          'Referer': 'https://market.wuread.cn/market-admin/material/rankings',
          'Cookie': getCookie(),
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
        },
        body
      });
      if (res.status === 429) { await sleep(8000 * (i + 1)); continue; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const d = await res.json();
      if (d && typeof d === 'object' && Array.isArray(d.rows)) return d.rows;
      throw new Error('响应无 rows: ' + JSON.stringify(d).slice(0, 120));
    } catch (e) {
      lastErr = e;
      await sleep(3000 * (i + 1));
    }
  }
  throw lastErr;
}

// 拉取某业务线消耗>MIN_CONSUME 的全量行（按消耗降序翻页，整页低于阈值即停）
async function pullAll(pline) {
  const out = [];
  for (let offset = 0; ; offset += LIMIT) {
    const rows = await page(pline, offset);
    if (!rows.length) break;
    for (const r of rows) {
      const c = Number(r.consume) || 0;
      if (c > MIN_CONSUME) out.push(r);
    }
    const last = Number(rows[rows.length - 1]?.consume) || 0;
    if (rows.length < LIMIT || last <= MIN_CONSUME) break;
    await sleep(PAGE_GAP_MS);
  }
  return out;
}

function pick(r) {
  const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    selfMaterialId: r.selfMaterialId ?? null,
    ttMaterialId: r.ttMaterialId ?? null,
    materialName: r.materialName || '',
    materialUrl: r.materialUrl || '',
    materialCoverUrl: r.materialCoverUrl || '',
    consume: n(r.consume),
    consumePlanNumRate: n(r.consumePlanNumRate),
    planNumYesterday: Math.round(n(r.planNumYesterday)),
    planNumDay: Math.round(n(r.planNumDay)),
    czMoneyDay: n(r.czMoneyDay),
    mixConsume: n(r.mixConsume),
    roi: n(r.roi),
    ctrDay: n(r.ctrDay),
    cvrDay: n(r.cvrDay),
    consumeDay3: n(r.consumeDay3),
    consumeDay7: n(r.consumeDay7),
    consumeDay15: n(r.consumeDay15),
    roiDay3: n(r.roiDay3),
    roiDay7: n(r.roiDay7),
    roiDay15: n(r.roiDay15)
  };
}

async function main() {
  console.log('开始：业务线=' + PLINES + '，消耗>' + MIN_CONSUME);
  const merged = await pullAll(PLINES);
  if (!merged.length) { console.error('合并口径返回 0 行，疑似 Cookie 失效，中止（不覆盖数据）'); process.exit(2); }
  console.log('合并口径 ' + merged.length + ' 条');

  // 两条单线的素材 ID 集合 → 标记跨线素材
  const sets = {};
  for (const code of PLINES.split(',')) {
    if (!LINE_LABELS[code]) continue;
    const rows = await pullAll(code);
    sets[code] = new Set(rows.map(r => String(r.selfMaterialId)));
    console.log(LINE_LABELS[code] + ' ' + rows.length + ' 条（用于跨线标记）');
    await sleep(PAGE_GAP_MS);
  }

  merged.sort((a, b) => (Number(b.consume) || 0) - (Number(a.consume) || 0));
  const items = merged.map((r, i) => {
    const id = String(r.selfMaterialId);
    const lines = Object.keys(sets).filter(c => sets[c].has(id)).map(c => LINE_LABELS[c]);
    return {
      _businessLine: BIZ_LABEL,
      _businessLineCode: PLINES,
      _lines: lines.length ? lines : [LINE_LABELS[PLINES.split(',')[0]]],
      _bothLines: lines.length > 1,
      _rank: i + 1,
      ...pick(r)
    };
  });

  const now = new Date();
  const payload = {
    updateTime: now.toISOString(),
    updateTimeCN: now.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }),
    total: items.length,
    source: '智投 listNoCount（一次请求 plineForm=' + PLINES + '，与页面同口径；消耗>' + MIN_CONSUME + '）',
    items
  };
  const dataJs = 'window.MR_DATA = ' + JSON.stringify(payload) + ';\n';
  fs.writeFileSync(path.join(ROOT, 'rankings_data.js'), dataJs);

  // 同步刷新 index.html 里的内嵌兜底数据（单文件离线打开时也有最新数据）
  const htmlPath = path.join(ROOT, 'index.html');
  if (fs.existsSync(htmlPath)) {
    let html = fs.readFileSync(htmlPath, 'utf8');
    const fbLine = 'window.MR_FALLBACK = ' + JSON.stringify(payload) + ';';
    if (html.includes('window.MR_FALLBACK = ')) {
      html = html.replace(/^[ \t]*window\.MR_FALLBACK = .*;$/m, '  ' + fbLine);
    } else {
      html = html.replace('</head>', '<script>' + fbLine + '</script>\n</head>');
    }
    fs.writeFileSync(htmlPath, html);
  }

  const both = items.filter(x => x._bothLines).length;
  console.log('完成：' + items.length + ' 条（跨线 ' + both + ' 条），更新时间 ' + payload.updateTimeCN);
  console.log('已写入 rankings_data.js 并同步 index.html 兜底数据');
}

main().catch(e => { console.error('更新失败：', e.message); process.exit(1); });
