// 衣橱纯函数（三期第 6 件第一批）：校验新衣服/修改项、调色板匹配与 ID 检查。不读写文件、不联网。

export const CATS = ['外套', '上衣', '裤子', '鞋', '配饰'];
export const WARMS = ['薄', '中', '厚'];
export const OCCS = ['休闲', '通勤', '正式'];
export const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;

export const PALETTE = [
  ['黑', '#1c1c1e'],
  ['白', '#f5f5f7'],
  ['灰', '#8e8e93'],
  ['深蓝', '#2c3e66'],
  ['浅蓝', '#9fb8d8'],
  ['蓝', '#2f6fdb'],
  ['红', '#d0312d'],
  ['粉', '#f2a7b8'],
  ['橙', '#f28c28'],
  ['黄', '#f2c94c'],
  ['绿', '#3a9d5d'],
  ['橄榄绿', '#7a8b5c'],
  ['卡其', '#c2ab7f'],
  ['棕', '#6b4a2b'],
  ['紫', '#7d5ba6'],
  ['米色', '#e9e4da'],
];

const rgb = hex => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

const PALETTE_RGB = PALETTE.map(([name, hex]) => [name, rgb(hex)]);

export function colorName(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return '未知';
  const [r, g, b] = rgb(hex);
  let bestName = PALETTE_RGB[0][0];
  let bestDist = Infinity;
  for (const [name, [pr, pg, pb]] of PALETTE_RGB) {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bestDist) {
      bestDist = d;
      bestName = name;
    }
  }
  return bestName;
}

export function isId(s) {
  return typeof s === 'string' && /^[0-9a-f-]{36}$/.test(s);
}

const cleanName = s => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();

const ALLOWED_NEW = new Set(['image', 'name', 'cat', 'warm', 'occ', 'waterproof', 'color']);
const ALLOWED_PATCH = new Set(['name', 'cat', 'warm', 'occ', 'waterproof', 'skipDays']);

export function checkNewItem(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('请求内容格式不对');
  }
  for (const k of Object.keys(body)) {
    if (!ALLOWED_NEW.has(k)) throw new Error(`多了不认识的字段：${k}`);
  }
  if (typeof body.image !== 'string' || !body.image.startsWith('data:image/jpeg;base64,')) {
    throw new Error('只收 JPEG 照片');
  }
  const b64 = body.image.slice('data:image/jpeg;base64,'.length);
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    throw new Error('照片数据格式不对');
  }
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error('照片不能超过 1.5 MB');
  }
  if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    throw new Error('照片不是有效的 JPEG 文件');
  }

  if (!CATS.includes(body.cat)) throw new Error('类别不对');
  if (!WARMS.includes(body.warm)) throw new Error('厚薄不对');
  if (!OCCS.includes(body.occ)) throw new Error('场合不对');

  const waterproof = body.waterproof === undefined ? false : body.waterproof;
  if (typeof waterproof !== 'boolean') throw new Error('防水标志格式不对');
  if (waterproof && body.cat !== '外套' && body.cat !== '鞋') {
    throw new Error('只有外套或鞋才能标防水');
  }

  if (typeof body.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(body.color)) {
    throw new Error('颜色格式不对');
  }
  const color = body.color.toLowerCase();
  const cName = colorName(color);

  let name;
  if (body.name === undefined || body.name === null) {
    name = `${cName}${body.cat}`;
  } else if (typeof body.name !== 'string') {
    throw new Error('名字格式不对');
  } else {
    const trimmed = cleanName(body.name);
    if (!trimmed) name = `${cName}${body.cat}`;
    else if (trimmed.length > 20) throw new Error('名字最多 20 个字');
    else name = trimmed;
  }

  return {
    bytes,
    item: {
      name,
      cat: body.cat,
      warm: body.warm,
      occ: body.occ,
      waterproof,
      color,
      colorName: cName,
    },
  };
}

export function checkPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('请求内容格式不对');
  }
  const keys = Object.keys(body);
  if (!keys.length) throw new Error('没有要改的字段');
  for (const k of keys) {
    if (!ALLOWED_PATCH.has(k)) throw new Error(`多了不认识的字段：${k}`);
  }

  const out = {};
  if ('cat' in body) {
    if (!CATS.includes(body.cat)) throw new Error('类别不对');
    out.cat = body.cat;
  }
  if ('warm' in body) {
    if (!WARMS.includes(body.warm)) throw new Error('厚薄不对');
    out.warm = body.warm;
  }
  if ('occ' in body) {
    if (!OCCS.includes(body.occ)) throw new Error('场合不对');
    out.occ = body.occ;
  }
  if ('waterproof' in body) {
    if (typeof body.waterproof !== 'boolean') throw new Error('防水标志格式不对');
    if (body.waterproof && 'cat' in out && out.cat !== '外套' && out.cat !== '鞋') {
      throw new Error('只有外套或鞋才能标防水');
    }
    out.waterproof = body.waterproof;
  }
  if ('name' in body) {
    if (typeof body.name !== 'string') throw new Error('名字格式不对');
    const trimmed = cleanName(body.name);
    if (!trimmed || trimmed.length > 20) throw new Error('名字得是 1–20 个字');
    out.name = trimmed;
  }
  if ('skipDays' in body) {
    if (body.skipDays !== 0 && body.skipDays !== 3 && body.skipDays !== 7) {
      throw new Error('skipDays 只能是 0、3 或 7');
    }
    out.skipDays = body.skipDays;
  }
  return out;
}

export function sortWardrobeItems(items) {
  return [...items].sort((a, b) =>
    CATS.indexOf(a.cat) - CATS.indexOf(b.cat)
    || String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))
  );
}
