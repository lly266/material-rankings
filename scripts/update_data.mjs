// 智投素材排行榜数据自动更新脚本
// 用法：COOKIE="shiroCookie=xxxx" node scripts/update_data.mjs
// 全业务线方案：逐条业务线拉取（多线合并请求服务端会超时，单线快），
// 再按智投服务端同口径精确合并——消耗/计划数/花费等可加指标跨线求和，
// 均广告消耗=总消耗÷总计划数（与页面合并视图实测一致），比率类指标取消耗最大线的值。
// 可调参数（环境变量）：COOKIE / MIN_CONSUME(默认500) / PLINES(默认全业务线，逗号分隔)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://market.wuread.cn/market-admin/material/rankings/listNoCount';
const LIMIT = 100;
const PAGE_GAP_MS = 1500;
const MAX_RETRY = 4;
const MIN_CONSUME = Number(process.env.MIN_CONSUME) || 500;
// 业务线枚举（2026-12-01 从排行榜页面 HTML 抓取的真实 value => 文案），novel:true 为小说类
const LINE_DEFS = [
  { v: 'xmtplay',    label: '新媒体-短剧' },
  { v: 'cltplay',    label: '客户端-付费短剧' },
  { v: 'kyyplay',    label: '快应用-短剧' },
  { v: 'syhplay',    label: '客户端-免费短剧' },
  { v: 'syhkyyplay', label: '快应用-免费短剧' },
  { v: 'cpsvideomf', label: '新媒体-免费短剧' },
  { v: 'nxhplay',    label: '内循环-短剧' },
  { v: 'nxhplaymf',  label: '内循环-免费短剧' },
  { v: 'nxhcpsplay', label: '内循环-分销短剧' },
  { v: 'nxhfplaymf', label: '内循环-分销免费短剧' },
  { v: 'fxdjfx',     label: '番茄短剧分销' },
  { v: 'wxdrama',    label: '微信短剧' },
  { v: 'kyy',        label: '快应用' },
  { v: 'syh',        label: '商业化-客户端' },
  { v: 'syhkyy',     label: '商业化-快应用' },
  { v: 'cltgold',    label: '客户端-金币' },
  { v: 'hwkyy',      label: '华为快应用' },
  { v: 'cpsread',    label: '新媒体-阳光小程序' },
  { v: 'cpsshort',   label: '新媒体-短篇' },
  { v: 'cpsdyfree',  label: '头条端原生-免费' },
  { v: 'cpsdy',      label: '头条端原生-付费' },
  { v: 'syhplaymjb', label: '客户端-免费马甲包' },
  { v: 'wxiaanat',   label: '微信IAA端原生' },
  { v: 'cpsyg',      label: '新媒体-阳光书城', novel: true },
  { v: 'cpsfree',    label: '新媒体-免费小说', novel: true },
  { v: 'nxh',        label: '内循环-付费小说', novel: true },
  { v: 'nxhfree',    label: '内循环-免费小说', novel: true },
  { v: 'cltmain',    label: '客户端-付费小说', novel: true }
];
const LINE_LABELS = Object.fromEntries(LINE_DEFS.map(d => [d.v, d.label]));
const ALL_PLINES = LINE_DEFS.map(d => d.v).join(',');
const PLINES = process.env.PLINES || ALL_PLINES;
const BIZ_LABEL = '全业务线合并';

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

// 跨线求和的可加指标（与智投服务端聚合口径一致）
const ADD_FIELDS = ['consume', 'czMoneyDay', 'mixConsume', 'consumeDay3', 'consumeDay7', 'consumeDay15'];
// 比率类指标不可求和，取消耗最大业务线的值
const RATE_FIELDS = ['roi', 'ctrDay', 'cvrDay', 'roiDay3', 'roiDay7', 'roiDay15'];

async function main() {
  const codes = PLINES.split(',').filter(c => LINE_LABELS[c]);
  if (!codes.length) { console.error('PLINES 里没有可识别的业务线代号'); process.exit(1); }
  console.log('开始：业务线 ' + codes.length + ' 条，消耗>' + MIN_CONSUME);

  // 1) 逐条业务线拉取
  const perLine = {};
  let totalRows = 0;
  for (const code of codes) {
    const rows = await pullAll(code);
    perLine[code] = rows;
    totalRows += rows.length;
    console.log(LINE_LABELS[code] + ': ' + rows.length + ' 条');
    await sleep(PAGE_GAP_MS);
  }
  if (!totalRows) { console.error('所有业务线均返回 0 行，疑似 Cookie 失效，中止（不覆盖数据）'); process.exit(2); }

  // 2) 跨线合并：同一素材（素材ID，缺失时用 名称|url 复合键）各线求和
  const map = new Map();
  for (const code of codes) {
    for (const raw of perLine[code]) {
      const key = raw.selfMaterialId != null
        ? 'id:' + String(raw.selfMaterialId)
        : 'n:' + (raw.materialName || '') + '|' + (raw.materialUrl || '');
      let it = map.get(key);
      if (!it) {
        it = { row: pick(raw), lines: [LINE_LABELS[code]], dom: raw };
        map.set(key, it);
      } else {
        it.lines.push(LINE_LABELS[code]);
        for (const f of ADD_FIELDS) it.row[f] = (Number(it.row[f]) || 0) + (Number(raw[f]) || 0);
        it.row.planNumDay += Math.round(Number(raw.planNumDay) || 0);
        it.row.planNumYesterday += Math.round(Number(raw.planNumYesterday) || 0);
        if ((Number(raw.consume) || 0) > (Number(it.dom.consume) || 0)) it.dom = raw;
        for (const f of RATE_FIELDS) it.row[f] = Number(it.dom[f]) || 0;
      }
    }
  }
  const mergedArr = [...map.values()];
  for (const it of mergedArr) {
    it.row.consumePlanNumRate = it.row.planNumDay > 0 ? it.row.consume / it.row.planNumDay : 0;
  }
  mergedArr.sort((a, b) => b.row.consume - a.row.consume);
  console.log('合并后 ' + mergedArr.length + ' 条素材');

  const items = mergedArr.map((it, i) => ({
    _businessLine: BIZ_LABEL,
    _businessLineCode: PLINES,
    _lines: it.lines,
    _bothLines: it.lines.length > 1,
    _rank: i + 1,
    ...it.row
  }));

  const now = new Date();
  const payload = {
    updateTime: now.toISOString(),
    updateTimeCN: now.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }),
    total: items.length,
    source: '智投 listNoCount（逐线拉取 ' + codes.length + ' 条业务线，按智投合并口径精确合并；消耗>' + MIN_CONSUME + '）',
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
