import { type BlueprintId } from './constants.js';
import { type CityDistrictId, type PublicStructureSummary } from './types.js';

export type CityBuildingCategory =
  | 'bank'
  | 'exchange'
  | 'police'
  | 'civic'
  | 'hospital'
  | 'pharmacy'
  | 'hotel'
  | 'metro'
  | 'commerce'
  | 'dining'
  | 'culture'
  | 'park'
  | 'fitness'
  | 'media'
  | 'residence'
  | 'landmark';

export interface GridRect {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
}

export interface CityBuildingInteriorMeta {
  readonly theme:
    | 'marble_bank'
    | 'trading_floor'
    | 'police_hq'
    | 'civic_hall'
    | 'hospital_ward'
    | 'pharmacy_shop'
    | 'grand_hotel'
    | 'metro_platform'
    | 'dept_mall'
    | 'cozy_cafe'
    | 'neon_cinema'
    | 'jazz_bar'
    | 'bookstore_lib'
    | 'conservatory'
    | 'fitness_club'
    | 'press_newsroom'
    | 'waterfront_lounge'
    | 'cozy_home';
  readonly tagline: string;
  readonly openingHours: string;
  readonly warmthBonus: number;
  readonly floorColor: string;
  readonly floorAccent: string;
  readonly wallColor: string;
  readonly accentColor: string;
  readonly services: readonly string[];
  readonly visitorActionLabel: string;
  readonly visitorActionToast: string;
}

export interface CityBuildingSpec {
  readonly id: string;
  readonly name: string;
  readonly asset: string;
  readonly category: CityBuildingCategory;
  readonly districtId: CityDistrictId;
  /** Bottom-center visual anchor in 64x64 tile coordinates */
  readonly gx: number;
  readonly gz: number;
  readonly drawW: number;
  readonly halfW: number;
  readonly hUp: number;
  readonly label?: string;
  readonly labelColor?: string;
  readonly warmGlow?: boolean;
  /** Permanent core landmarks always exist & fuse cleanly with live server structures */
  readonly permanent: boolean;
  /** Solid impassable wall footprint in integer tile coordinates (shared by backend A* & frontend visitor!) */
  readonly solidRect: GridRect;
  /** Walkable doorstep tile immediately in front of the main entrance */
  readonly doorTile: { readonly gx: number; readonly gz: number };
  readonly interior: CityBuildingInteriorMeta;
}

const HOME_INTERIOR = (
  name: string,
  accent: string,
  tagline = '温馨的梧桐住宅区公寓，木质地板与暖黄台灯驱散夜寒。',
): CityBuildingInteriorMeta => ({
  theme: 'cozy_home',
  tagline,
  openingHours: '全天开放参观',
  warmthBonus: 10,
  floorColor: '#8f6b4b',
  floorAccent: '#7c5b3e',
  wallColor: '#3b3346',
  accentColor: accent,
  services: ['都市恒温客厅', '社区邻里留言板', '梧桐窗景眺望'],
  visitorActionLabel: '在客厅小憩片刻',
  visitorActionToast: `你在「${name}」的窗边沙发小憩片刻，听着楼下梧桐叶沙沙作响。`,
});

/**
 * Single Source of Truth for ALL Star City 2.5D Buildings (22 Core Landmarks + 24 Suburban Homes).
 * Guarantees 1:1 alignment between:
 *  1) Backend A* solid wall collision (`@world/server`)
 *  2) Frontend 2.5D rendering, hitboxes & Visitor A* collision (`@world/web`)
 *  3) Click-to-enter Interactive 2.5D Building Interiors (`BuildingInteriorModal`)
 */
export const CITY_BUILDINGS: readonly CityBuildingSpec[] = [
  // =========================================================================
  // DISTRICT 1: NW FINANCIAL & CIVIC CORE (18..29, 18..29)
  // =========================================================================
  {
    id: 'mp_grand_bank',
    name: '星城中央银行',
    asset: 'b_grand_bank',
    category: 'bank',
    districtId: 'financial',
    gx: 20.6,
    gz: 24.1,
    drawW: 168,
    halfW: 1.9,
    hUp: 4.2,
    label: '星城中央银行',
    labelColor: '#93c5fd',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 19, z0: 21, x1: 22, z1: 23 },
    doorTile: { gx: 21, gz: 25 },
    interior: {
      theme: 'marble_bank',
      tagline: '花岗岩穹顶大厅、金库闸门与星元银行券清算柜台。',
      openingHours: '08:00 - 22:00（金库全天值守）',
      warmthBonus: 10,
      floorColor: '#d4ccb8',
      floorAccent: '#bfb59e',
      wallColor: '#27364c',
      accentColor: '#93c5fd',
      services: ['星元存兑柜台', '银行券准备金公示', '商会信用借贷'],
      visitorActionLabel: '查询今日星元牌价',
      visitorActionToast: '大堂经理向你递上今日星元牌价单：金银基准汇率锚定 1:10，流通稳定。',
    },
  },
  {
    id: 'mp_press_hq',
    name: '星城晨报社',
    asset: 'b_press_hq',
    category: 'media',
    districtId: 'financial',
    gx: 23.8,
    gz: 22.8,
    drawW: 102,
    halfW: 1.1,
    hUp: 2.8,
    label: '星城晨报社',
    labelColor: '#fbbf24',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 23, z0: 21, x1: 24, z1: 22 },
    doorTile: { gx: 24, gz: 23 },
    interior: {
      theme: 'press_newsroom',
      tagline: '全城头条采编中心，顾萤火常在此整理每日星城快讯。',
      openingHours: '24 小时采编室',
      warmthBonus: 8,
      floorColor: '#6d5846',
      floorAccent: '#5d4a3a',
      wallColor: '#2a2433',
      accentColor: '#fbbf24',
      services: ['星城今日头条墙', '街头八卦线索板', '印刷机房档案'],
      visitorActionLabel: '翻阅最新一期《星城晨报》',
      visitorActionToast: '油墨飘香的新刊刚下印机，头版正追踪星城金融峰会与市长选情！',
    },
  },
  {
    id: 'mp_corp_wide',
    name: '星城商品交易所',
    asset: 'b_corp_wide',
    category: 'exchange',
    districtId: 'financial',
    gx: 27.0,
    gz: 23.2,
    drawW: 156,
    halfW: 1.8,
    hUp: 3.3,
    label: '星城交易所',
    labelColor: '#fde047',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 26, z0: 20, x1: 28, z1: 22 },
    doorTile: { gx: 27, gz: 24 },
    interior: {
      theme: 'trading_floor',
      tagline: '大宗建材、原料与贵金属全天候限价撮合交易大厅。',
      openingHours: '全天候连续竞价',
      warmthBonus: 9,
      floorColor: '#243447',
      floorAccent: '#1d2b3b',
      wallColor: '#111b29',
      accentColor: '#fde047',
      services: ['实时大屏电子行情', '限价挂单撮合席位', '大宗商品交割台'],
      visitorActionLabel: '旁听交易大厅报价',
      visitorActionToast: '大屏红绿数字飞速跳动，交易员正高声呼喊建材与精铁最新成交价！',
    },
  },
  {
    id: 'mp_police',
    name: '星城警署',
    asset: 'b_police',
    category: 'police',
    districtId: 'financial',
    gx: 20.6,
    gz: 29.0,
    drawW: 154,
    halfW: 1.8,
    hUp: 3.0,
    label: '星城警署',
    labelColor: '#bae6fd',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 19, z0: 26, x1: 22, z1: 28 },
    doorTile: { gx: 21, gz: 29 },
    interior: {
      theme: 'police_hq',
      tagline: '星城治安调度指挥中心，通缉公告与街区巡逻记录一目了然。',
      openingHours: '24 小时警务值班',
      warmthBonus: 9,
      floorColor: '#394b5e',
      floorAccent: '#304050',
      wallColor: '#1b2838',
      accentColor: '#38bdf8',
      services: ['治安通缉与声誉榜', '街区联防调度屏', '市民报案受理台'],
      visitorActionLabel: '向值班警官打招呼',
      visitorActionToast: '值班警官敬了个礼：「星城各街区巡逻正常，有异常情况欢迎随时反馈！」',
    },
  },
  {
    id: 'mp_corp_hq',
    name: 'AI 创新大厦',
    asset: 'b_corp_hq',
    category: 'landmark',
    districtId: 'financial',
    gx: 27.0,
    gz: 29.0,
    drawW: 120,
    halfW: 1.4,
    hUp: 3.5,
    label: 'AI 创新大厦',
    labelColor: '#38bdf8',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 26, z0: 26, x1: 28, z1: 27 },
    doorTile: { gx: 27, gz: 29 },
    interior: {
      theme: 'trading_floor',
      tagline: '星城智能铸币与创客科技中心，汇集全城顶尖工程大脑。',
      openingHours: '09:00 - 23:00',
      warmthBonus: 9,
      floorColor: '#28394c',
      floorAccent: '#213040',
      wallColor: '#131f2e',
      accentColor: '#38bdf8',
      services: ['铸币精密工坊', 'AI 城市数字孪生沙盘', '外接 Agent 协议展厅'],
      visitorActionLabel: '参观数字孪生沙盘',
      visitorActionToast: '全息沙盘上正闪烁着星城 8 位自主居民的实时足迹与交易流！',
    },
  },

  // =========================================================================
  // DISTRICT 2: NE MUNICIPAL & MEDICAL CAMPUS (34..45, 18..29)
  // =========================================================================
  {
    id: 'mp_city_hall',
    name: '星城市政厅',
    asset: 'b_city_hall',
    category: 'civic',
    districtId: 'municipal',
    gx: 36.8,
    gz: 23.6,
    drawW: 168,
    halfW: 1.9,
    hUp: 3.8,
    label: '星城市政厅',
    labelColor: '#fbbf24',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 35, z0: 21, x1: 38, z1: 22 },
    doorTile: { gx: 37, gz: 24 },
    interior: {
      theme: 'civic_hall',
      tagline: '市民议事厅、7 日轮值市长选举票箱与商会税收公示大厅。',
      openingHours: '08:30 - 20:00',
      warmthBonus: 10,
      floorColor: '#cbbba0',
      floorAccent: '#baa98c',
      wallColor: '#3a272a',
      accentColor: '#fbbf24',
      services: ['现行市民公约法典', '市长大选实况席位', '公共财政金库概览'],
      visitorActionLabel: '旁听市民议会发言',
      visitorActionToast: '议事厅正讨论商业步行街夜景改造与冬季暖气保供方案。',
    },
  },
  {
    id: 'mp_pharmacy',
    name: '24H 药房',
    asset: 'b_pharmacy',
    category: 'pharmacy',
    districtId: 'municipal',
    gx: 40.2,
    gz: 23.6,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.0,
    label: '24H 药房',
    labelColor: '#67e8f9',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 39, z0: 22, x1: 41, z1: 23 },
    doorTile: { gx: 40, gz: 24 },
    interior: {
      theme: 'pharmacy_shop',
      tagline: '全天候亮灯的社区便民药房，常备急救包、维生素与暖身姜茶。',
      openingHours: '24 小时营业',
      warmthBonus: 10,
      floorColor: '#dcecf0',
      floorAccent: '#c7dfe6',
      wallColor: '#1f4452',
      accentColor: '#22d3ee',
      services: ['急救绷带与能量补剂', '暴雪防寒热饮柜', '健康自测站'],
      visitorActionLabel: '领一杯免费暖身姜茶',
      visitorActionToast: '药师笑着递来一杯热腾腾的姜茶：「天气转凉，逛街注意保暖！」',
    },
  },
  {
    id: 'mp_hospital',
    name: '星城医院',
    asset: 'b_hospital',
    category: 'hospital',
    districtId: 'municipal',
    gx: 43.4,
    gz: 23.4,
    drawW: 168,
    halfW: 1.9,
    hUp: 3.6,
    label: '星城医院',
    labelColor: '#7dd3fc',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 42, z0: 21, x1: 45, z1: 23 },
    doorTile: { gx: 43, gz: 24 },
    interior: {
      theme: 'hospital_ward',
      tagline: '星城综合医疗中心：受伤居民靠近或入院即可获得 +1.6 HP/s 快速康复！',
      openingHours: '24 小时急诊 + 停机坪救援',
      warmthBonus: 12,
      floorColor: '#dbe8f0',
      floorAccent: '#c5dae8',
      wallColor: '#1e3a54',
      accentColor: '#38bdf8',
      services: ['全城居民健康监护屏', '恒温康复病房 (+1.6 HP/s)', '急救直升机调度台'],
      visitorActionLabel: '做一次免费快速体检',
      visitorActionToast: '星城医院健康提示：生命体征满格 100/100，精神饱满，适合探索全城！',
    },
  },
  {
    id: 'mp_hotel',
    name: '星城大酒店',
    asset: 'b_hotel',
    category: 'hotel',
    districtId: 'municipal',
    gx: 36.6,
    gz: 29.1,
    drawW: 126,
    halfW: 1.4,
    hUp: 3.5,
    label: '星城大酒店',
    labelColor: '#f9a8d4',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 35, z0: 26, x1: 37, z1: 28 },
    doorTile: { gx: 36, gz: 29 },
    interior: {
      theme: 'grand_hotel',
      tagline: '古典水晶吊灯大堂、地暖客房与商旅人士夜间会客厅。',
      openingHours: '24 小时礼宾前台',
      warmthBonus: 12,
      floorColor: '#7c2d3c',
      floorAccent: '#692432',
      wallColor: '#2d1e28',
      accentColor: '#f9a8d4',
      services: ['恒温奢华大堂', '星城名流夜茶座', '旅客行李寄存处'],
      visitorActionLabel: '在酒店大堂品尝迎宾红茶',
      visitorActionToast: '礼宾员奉上热红茶与钢琴轻音乐，窗外中央环岛灯火尽收眼底。',
    },
  },
  {
    id: 'mp_clock_tower',
    name: '星城钟楼',
    asset: 'b_clock_tower',
    category: 'landmark',
    districtId: 'municipal',
    gx: 40.3,
    gz: 28.9,
    drawW: 62,
    halfW: 0.65,
    hUp: 2.6,
    label: '星城钟楼',
    labelColor: '#fde68a',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 40, z0: 27, x1: 40, z1: 27 },
    doorTile: { gx: 40, gz: 29 },
    interior: {
      theme: 'civic_hall',
      tagline: '红砖复古报时钟楼与高空治安瞭望台，俯瞰星城东西干道。',
      openingHours: '07:00 - 22:00 观景台开放',
      warmthBonus: 6,
      floorColor: '#8d6e56',
      floorAccent: '#7b5f4a',
      wallColor: '#3d2524',
      accentColor: '#fde68a',
      services: ['机械齿轮钟室', '高空全城瞭望窗', '治安警戒哨台'],
      visitorActionLabel: '敲响整点祈福钟声',
      visitorActionToast: '浑厚悠扬的铜钟声在星城广场回荡，街上行人纷纷抬头望向钟楼！',
    },
  },

  // =========================================================================
  // DISTRICT 3: SW COMMERCIAL HIGH STREET (18..29, 34..45)
  // =========================================================================
  {
    id: 'mp_metro_station',
    name: '星城地铁站',
    asset: 'b_metro_station',
    category: 'metro',
    districtId: 'commercial',
    gx: 23.8,
    gz: 35.8,
    drawW: 110,
    halfW: 1.2,
    hUp: 1.8,
    label: '星城地铁站',
    labelColor: '#38bdf8',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 23, z0: 34, x1: 24, z1: 35 },
    doorTile: { gx: 24, gz: 36 },
    interior: {
      theme: 'metro_platform',
      tagline: '星城环线地铁枢纽：点击下方任意站点即可瞬乘地铁直达全城各区！',
      openingHours: '05:30 - 24:00（星环快线）',
      warmthBonus: 8,
      floorColor: '#475569',
      floorAccent: '#3b4759',
      wallColor: '#172536',
      accentColor: '#38bdf8',
      services: ['6 大街区快线直达', '自动售票闸机', '换乘路线电子屏'],
      visitorActionLabel: '查看星城地铁路线图',
      visitorActionToast: '点击站台内的「乘车直达」按钮，可瞬间搭乘地铁穿梭全城任意街区！',
    },
  },
  {
    id: 'mp_dept_store',
    name: '星城百货',
    asset: 'b_dept_store',
    category: 'commerce',
    districtId: 'commercial',
    gx: 20.4,
    gz: 38.4,
    drawW: 150,
    halfW: 1.7,
    hUp: 2.6,
    label: '星城百货',
    labelColor: '#fda4af',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 19, z0: 36, x1: 21, z1: 38 },
    doorTile: { gx: 20, gz: 39 },
    interior: {
      theme: 'dept_mall',
      tagline: '星城最繁华的精品百货商场：四季服饰、家居好物与全城在售商铺集锦。',
      openingHours: '09:30 - 22:30',
      warmthBonus: 10,
      floorColor: '#e5ddd0',
      floorAccent: '#d6ccb9',
      wallColor: '#3a2232',
      accentColor: '#fda4af',
      services: ['全城在售货品橱窗', '冬季防寒大衣专柜', '精品礼盒包装台'],
      visitorActionLabel: '逛一圈百货橱窗',
      visitorActionToast: '落地橱窗里陈列着手工毛皮大衣与精铁工具，商街人来人往热闹非凡！',
    },
  },
  {
    id: 'mp_bakery',
    name: '晨光烘焙坊',
    asset: 's_bakery',
    category: 'dining',
    districtId: 'commercial',
    gx: 26.5,
    gz: 37.8,
    drawW: 104,
    halfW: 1.2,
    hUp: 1.4,
    label: '晨光烘焙坊',
    labelColor: '#fde68a',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 25, z0: 36, x1: 27, z1: 36 },
    doorTile: { gx: 26, gz: 38 },
    interior: {
      theme: 'cozy_cafe',
      tagline: '苏青禾与周明轩联营的现烤烘焙工坊，黄油可颂与炭烤牛排香气四溢！',
      openingHours: '07:00 - 21:30',
      warmthBonus: 11,
      floorColor: '#a67b54',
      floorAccent: '#946c47',
      wallColor: '#3e271e',
      accentColor: '#fde68a',
      services: ['现烤黄油可颂炉', '24H 无人自助货架', '露天咖啡外摆区'],
      visitorActionLabel: '试吃刚出炉的黄油可颂',
      visitorActionToast: '外酥里软的黄油可颂暖香扑鼻，连路过的居民都忍不住停下脚步！',
    },
  },
  {
    id: 'mp_ramen',
    name: '星城拉面馆',
    asset: 's_ramen',
    category: 'dining',
    districtId: 'commercial',
    gx: 28.5,
    gz: 41.0,
    drawW: 96,
    halfW: 1.1,
    hUp: 1.4,
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 28, z0: 40, x1: 29, z1: 40 },
    doorTile: { gx: 28, gz: 41 },
    interior: {
      theme: 'cozy_cafe',
      tagline: '暖帘微晃的深夜豚骨拉面吧台，打工与值夜班居民的心灵食堂。',
      openingHours: '11:00 - 02:00',
      warmthBonus: 11,
      floorColor: '#7c5d41',
      floorAccent: '#6b4f36',
      wallColor: '#2d1c19',
      accentColor: '#fb923c',
      services: ['浓郁豚骨拉面吧台', '热清酒与关东煮', '深夜食客留言墙'],
      visitorActionLabel: '点一碗招牌溏心蛋拉面',
      visitorActionToast: '老板端来一碗冒着白气的热汤拉面，暖意瞬间传遍全身！',
    },
  },
  {
    id: 'mp_cafe',
    name: '街角甜品屋',
    asset: 's_cafe',
    category: 'dining',
    districtId: 'commercial',
    gx: 20.2,
    gz: 41.0,
    drawW: 100,
    halfW: 1.15,
    hUp: 1.4,
    label: '街角甜品屋',
    labelColor: '#fde68a',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 19, z0: 40, x1: 21, z1: 40 },
    doorTile: { gx: 20, gz: 41 },
    interior: {
      theme: 'cozy_cafe',
      tagline: '薄荷绿门廊的精品咖啡甜品铺，午后晒太阳与聊天八卦的首选。',
      openingHours: '08:30 - 22:00',
      warmthBonus: 9,
      floorColor: '#b58d67',
      floorAccent: '#a37c58',
      wallColor: '#283635',
      accentColor: '#fde68a',
      services: ['手冲精品咖啡吧', '草莓奶油蛋糕柜', '阳光卡座'],
      visitorActionLabel: '点一杯焦糖玛奇朵',
      visitorActionToast: '拉花精致的焦糖玛奇朵端上桌，甜品屋里飘着轻快的爵士乐。',
    },
  },
  {
    id: 'mp_cinema',
    name: '星城霓虹影院',
    asset: 'b_cinema',
    category: 'culture',
    districtId: 'commercial',
    gx: 20.4,
    gz: 45.8,
    drawW: 126,
    halfW: 1.4,
    hUp: 2.0,
    label: '星城霓虹影院',
    labelColor: '#f472b6',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 19, z0: 44, x1: 21, z1: 45 },
    doorTile: { gx: 20, gz: 46 },
    interior: {
      theme: 'neon_cinema',
      tagline: '复古霓虹灯箱下的巨幕放映厅，循环展映星城建城以来的高光编年史！',
      openingHours: '10:00 - 01:00',
      warmthBonus: 10,
      floorColor: '#3a1c36',
      floorAccent: '#2c1429',
      wallColor: '#180d1d',
      accentColor: '#f472b6',
      services: ['星城纪录片巨幕厅', '焦糖爆米花吧台', '复古海报走廊'],
      visitorActionLabel: '买一份焦糖爆米花观影',
      visitorActionToast: '大银幕正回放星城最新高光事件，天鹅绒座椅舒适极了！',
    },
  },
  {
    id: 'mp_night_bar',
    name: '赤鸦爵士酒馆',
    asset: 'b_night_bar',
    category: 'dining',
    districtId: 'commercial',
    gx: 24.4,
    gz: 45.6,
    drawW: 104,
    halfW: 1.1,
    hUp: 1.6,
    label: '赤鸦爵士酒馆',
    labelColor: '#fb7185',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 23, z0: 44, x1: 25, z1: 45 },
    doorTile: { gx: 24, gz: 46 },
    interior: {
      theme: 'jazz_bar',
      tagline: '赤鸦·K 最常出没的地下爵士清吧，低音萨克斯与全城隐秘传闻交织。',
      openingHours: '17:00 - 03:00',
      warmthBonus: 10,
      floorColor: '#3b2429',
      floorAccent: '#2f1c21',
      wallColor: '#1a1117',
      accentColor: '#fb7185',
      services: ['驻场萨克斯舞台', '特调无酒精果饮吧', '地下江湖情报角'],
      visitorActionLabel: '听酒保讲一段星城传闻',
      visitorActionToast: '酒保擦拭着玻璃杯低声道：「听说今晚交易所的精铁买单背后有大动作…」',
    },
  },
  {
    id: 'mp_bookstore',
    name: '萤火书店',
    asset: 'b_bookstore',
    category: 'culture',
    districtId: 'commercial',
    gx: 28.0,
    gz: 45.6,
    drawW: 104,
    halfW: 1.1,
    hUp: 1.8,
    label: '萤火书店',
    labelColor: '#fcd34d',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 27, z0: 44, x1: 28, z1: 45 },
    doorTile: { gx: 28, gz: 46 },
    interior: {
      theme: 'bookstore_lib',
      tagline: '挑高木质书架与黑胶唱片角落，收藏星城历代市民公约与都市随笔。',
      openingHours: '09:00 - 23:00',
      warmthBonus: 9,
      floorColor: '#7a593d',
      floorAccent: '#694b33',
      wallColor: '#2b201b',
      accentColor: '#fcd34d',
      services: ['星城编年史专架', '安静阅读窗座', '黑胶试听台'],
      visitorActionLabel: '翻开《星城观察手记》',
      visitorActionToast: '泛黄扉页上写着：「每一座伟大的城市，都由居民每一次真实选择织就。」',
    },
  },

  // =========================================================================
  // DISTRICT 4 & CULTURAL/WATERFRONT LANDMARKS
  // =========================================================================
  {
    id: 'mp_flower_shop',
    name: '花艺温室',
    asset: 'b_flower_shop',
    category: 'park',
    districtId: 'park',
    gx: 38.7,
    gz: 36.2,
    drawW: 96,
    halfW: 1.0,
    hUp: 1.5,
    label: '花艺温室',
    labelColor: '#fda4af',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 38, z0: 35, x1: 39, z1: 35 },
    doorTile: { gx: 38, gz: 36 },
    interior: {
      theme: 'conservatory',
      tagline: '玻璃穹顶下的四季花房，毗邻镜湖喷泉与樱花林，满室芬芳。',
      openingHours: '08:00 - 20:00',
      warmthBonus: 9,
      floorColor: '#6f8f6b',
      floorAccent: '#5d7c59',
      wallColor: '#233b35',
      accentColor: '#fda4af',
      services: ['镜湖鲜切花束', '多肉植物温室展台', '花茶品鉴小桌'],
      visitorActionLabel: '挑一束樱花风铃花束',
      visitorActionToast: '玻璃温室里阳光正好，淡粉樱花与迷迭香香气令人心旷神怡！',
    },
  },
  {
    id: 'mp_gazebo_lake',
    name: '镜湖观景茶亭',
    asset: 'p_gazebo',
    category: 'park',
    districtId: 'park',
    gx: 38.7,
    gz: 38.8,
    drawW: 76,
    halfW: 0.7,
    hUp: 1.2,
    label: '镜湖茶亭',
    labelColor: '#86efac',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 38, z0: 37, x1: 38, z1: 37 },
    doorTile: { gx: 38, gz: 39 },
    interior: {
      theme: 'waterfront_lounge',
      tagline: '中央公园镜湖东畔的八角观景茶亭，微风拂过樱花与喷泉，最适合邻里对弈品茗。',
      openingHours: '全天候开放',
      warmthBonus: 6,
      floorColor: '#8c6d53',
      floorAccent: '#785c44',
      wallColor: '#1f363d',
      accentColor: '#86efac',
      services: ['镜湖碧螺春茶席', '樱花湖景长椅', '邻里围棋盘'],
      visitorActionLabel: '泡一壶镜湖茉莉清茶',
      visitorActionToast: '清茶幽香袅袅升起，窗外镜湖喷泉在阳光下闪烁碎金光芒。',
    },
  },
  {
    id: 'mp_gym',
    name: '星城健身会所',
    asset: 'b_gym',
    category: 'fitness',
    districtId: 'suburbs',
    gx: 12.0,
    gz: 37.6,
    drawW: 118,
    halfW: 1.2,
    hUp: 1.6,
    label: '健身会所',
    labelColor: '#34d399',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 11, z0: 36, x1: 12, z1: 37 },
    doorTile: { gx: 12, gz: 38 },
    interior: {
      theme: 'fitness_club',
      tagline: '落地玻璃力量训练房与有氧跑台，星城居民日常强身健体打卡地。',
      openingHours: '06:00 - 23:00',
      warmthBonus: 8,
      floorColor: '#334155',
      floorAccent: '#283444',
      wallColor: '#13202e',
      accentColor: '#34d399',
      services: ['有氧跑步机阵列', '综合力量训练区', '蛋白奶昔补给吧'],
      visitorActionLabel: '来一组 5 分钟热身拉伸',
      visitorActionToast: '拉伸完毕浑身轻松，仿佛体力条瞬间回满！',
    },
  },
  {
    id: 'mp_library',
    name: '星城图书馆',
    asset: 'b_library',
    category: 'culture',
    districtId: 'suburbs',
    gx: 36.8,
    gz: 13.6,
    drawW: 148,
    halfW: 1.6,
    hUp: 2.8,
    label: '星城图书馆',
    labelColor: '#c4b5fd',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 35, z0: 11, x1: 38, z1: 13 },
    doorTile: { gx: 37, gz: 14 },
    interior: {
      theme: 'bookstore_lib',
      tagline: '北区文化地标：典藏星城历史档案、制度法典与全城公民人物志。',
      openingHours: '08:00 - 22:00',
      warmthBonus: 10,
      floorColor: '#9c7e5e',
      floorAccent: '#8a6d4f',
      wallColor: '#28233a',
      accentColor: '#c4b5fd',
      services: ['历史档案总库', '穹顶自习阅览室', '星城规划模型展'],
      visitorActionLabel: '查阅星城创城档案馆',
      visitorActionToast: '馆藏卷宗记录了像素星城从荒野初辟到六大现代街区的完整历程。',
    },
  },
  {
    id: 'mp_waterfront_pier',
    name: '星河水岸露台',
    asset: 'b_waterfront_pier',
    category: 'park',
    districtId: 'suburbs',
    gx: 51.4,
    gz: 37.8,
    drawW: 132,
    halfW: 1.3,
    hUp: 1.8,
    label: '星河水岸露台',
    labelColor: '#7dd3fc',
    warmGlow: true,
    permanent: true,
    solidRect: { x0: 50, z0: 36, x1: 52, z1: 37 },
    doorTile: { gx: 51, gz: 38 },
    interior: {
      theme: 'waterfront_lounge',
      tagline: '临星河东运河而建的亲水木栈茶廊，夜幕串灯倒映波光粼粼。',
      openingHours: '全天开放',
      warmthBonus: 6,
      floorColor: '#8b6849',
      floorAccent: '#78573b',
      wallColor: '#1b3144',
      accentColor: '#7dd3fc',
      services: ['东运河观景木栈', '水岸串灯茶座', '石桥游船眺望点'],
      visitorActionLabel: '凭栏吹吹星河晚风',
      visitorActionToast: '清凉河风拂面，远处的石桥与东岸小屋倒映在星河运河水面上。',
    },
  },

  // =========================================================================
  // DISTRICT 5: COZY WUTONG RESIDENTIAL SUBURBS (24 Homes)
  // =========================================================================
  {
    id: 'mp_n_th1',
    name: '北梧桐联排 1 号',
    asset: 'b_townhouse_1',
    category: 'residence',
    districtId: 'suburbs',
    gx: 19.6,
    gz: 13.6,
    drawW: 82,
    halfW: 0.9,
    hUp: 3.2,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 19, z0: 11, x1: 20, z1: 13 },
    doorTile: { gx: 19, gz: 14 },
    interior: HOME_INTERIOR('北梧桐联排 1 号', '#93c5fd'),
  },
  {
    id: 'mp_n_th2',
    name: '北梧桐联排 2 号',
    asset: 'b_townhouse_2',
    category: 'residence',
    districtId: 'suburbs',
    gx: 22.3,
    gz: 13.6,
    drawW: 82,
    halfW: 0.9,
    hUp: 3.2,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 22, z0: 11, x1: 22, z1: 13 },
    doorTile: { gx: 22, gz: 14 },
    interior: HOME_INTERIOR('北梧桐联排 2 号', '#fca5a5'),
  },
  {
    id: 'mp_n_th3',
    name: '北梧桐联排 3 号',
    asset: 'b_townhouse_3',
    category: 'residence',
    districtId: 'suburbs',
    gx: 25.0,
    gz: 13.6,
    drawW: 82,
    halfW: 0.9,
    hUp: 3.2,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 24, z0: 11, x1: 25, z1: 13 },
    doorTile: { gx: 25, gz: 14 },
    interior: HOME_INTERIOR('北梧桐联排 3 号', '#fde68a'),
  },
  {
    id: 'mp_n_th4',
    name: '北梧桐联排 4 号',
    asset: 'b_townhouse_4',
    category: 'residence',
    districtId: 'suburbs',
    gx: 27.7,
    gz: 13.6,
    drawW: 82,
    halfW: 0.9,
    hUp: 3.2,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 27, z0: 11, x1: 28, z1: 13 },
    doorTile: { gx: 27, gz: 14 },
    interior: HOME_INTERIOR('北梧桐联排 4 号', '#86efac'),
  },
  {
    id: 'mp_n_h2',
    name: '书香蓝顶洋房',
    asset: 'b_house_blue',
    category: 'residence',
    districtId: 'suburbs',
    gx: 40.4,
    gz: 13.6,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 40, z0: 11, x1: 41, z1: 13 },
    doorTile: { gx: 40, gz: 14 },
    interior: HOME_INTERIOR('书香蓝顶洋房', '#7dd3fc'),
  },
  {
    id: 'mp_n_h3',
    name: '松木庭院小屋',
    asset: 'b_house_wood',
    category: 'residence',
    districtId: 'suburbs',
    gx: 43.8,
    gz: 13.6,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 43, z0: 11, x1: 44, z1: 13 },
    doorTile: { gx: 44, gz: 14 },
    interior: HOME_INTERIOR('松木庭院小屋', '#fdba74'),
  },
  {
    id: 'mp_n_th5',
    name: '北环拐角公寓',
    asset: 'b_townhouse_1',
    category: 'residence',
    districtId: 'suburbs',
    gx: 47.4,
    gz: 13.4,
    drawW: 84,
    halfW: 0.9,
    hUp: 3.0,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 47, z0: 11, x1: 48, z1: 13 },
    doorTile: { gx: 47, gz: 14 },
    interior: HOME_INTERIOR('北环拐角公寓', '#c4b5fd'),
  },
  {
    id: 'mp_ne_h1',
    name: '星河西岸紫顶别墅',
    asset: 'b_house_plum',
    category: 'residence',
    districtId: 'suburbs',
    gx: 51.4,
    gz: 13.4,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 51, z0: 11, x1: 52, z1: 13 },
    doorTile: { gx: 51, gz: 14 },
    interior: HOME_INTERIOR('星河西岸紫顶别墅', '#f0abfc'),
  },
  {
    id: 'mp_ne_h2',
    name: '星河东岸红瓦别墅',
    asset: 'b_house_red',
    category: 'residence',
    districtId: 'suburbs',
    gx: 58.6,
    gz: 13.4,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 58, z0: 11, x1: 59, z1: 13 },
    doorTile: { gx: 58, gz: 14 },
    interior: HOME_INTERIOR('星河东岸红瓦别墅', '#fda4af'),
  },
  {
    id: 'mp_ne_apt',
    name: '北运河景寓',
    asset: 'b_apt_tall_2',
    category: 'residence',
    districtId: 'suburbs',
    gx: 51.4,
    gz: 7.4,
    drawW: 112,
    halfW: 1.2,
    hUp: 2.0,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 50, z0: 6, x1: 52, z1: 7 },
    doorTile: { gx: 51, gz: 8 },
    interior: HOME_INTERIOR('北运河景寓', '#93c5fd'),
  },
  {
    id: 'mp_ne_cafe',
    name: '东岸运河咖啡屋',
    asset: 's_bakery',
    category: 'dining',
    districtId: 'suburbs',
    gx: 58.6,
    gz: 7.4,
    drawW: 102,
    halfW: 1.1,
    hUp: 1.4,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 58, z0: 6, x1: 59, z1: 7 },
    doorTile: { gx: 58, gz: 8 },
    interior: {
      theme: 'cozy_cafe',
      tagline: '星河东岸清静雅致的河景手作咖啡坊。',
      openingHours: '09:00 - 21:00',
      warmthBonus: 9,
      floorColor: '#a67b54',
      floorAccent: '#946c47',
      wallColor: '#3a241d',
      accentColor: '#fde68a',
      services: ['河畔露台手冲', '手作司康与果酱', '静谧阅读角'],
      visitorActionLabel: '点一壶花果茶看运河',
      visitorActionToast: '东岸远离闹市喧嚣，花果茶香伴着微风格外惬意。',
    },
  },
  {
    id: 'mp_w_a1',
    name: '西梧桐花园公寓',
    asset: 'b_apt_tall_2',
    category: 'residence',
    districtId: 'suburbs',
    gx: 12.0,
    gz: 21.8,
    drawW: 118,
    halfW: 1.3,
    hUp: 2.0,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 11, z0: 20, x1: 13, z1: 21 },
    doorTile: { gx: 12, gz: 22 },
    interior: HOME_INTERIOR('西梧桐花园公寓', '#93c5fd'),
  },
  {
    id: 'mp_w_a2',
    name: '西苑红砖联排',
    asset: 'b_townhouse_2',
    category: 'residence',
    districtId: 'suburbs',
    gx: 12.0,
    gz: 27.6,
    drawW: 86,
    halfW: 0.9,
    hUp: 3.0,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 11, z0: 25, x1: 12, z1: 27 },
    doorTile: { gx: 12, gz: 28 },
    interior: HOME_INTERIOR('西苑红砖联排', '#fca5a5'),
  },
  {
    id: 'mp_w_h2',
    name: '西南梅香小筑',
    asset: 'b_house_plum',
    category: 'residence',
    districtId: 'suburbs',
    gx: 12.0,
    gz: 43.4,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 11, z0: 41, x1: 12, z1: 43 },
    doorTile: { gx: 12, gz: 44 },
    interior: HOME_INTERIOR('西南梅香小筑', '#f0abfc'),
  },
  {
    id: 'mp_w_outer1',
    name: '西郊晴空别墅',
    asset: 'b_house_blue',
    category: 'residence',
    districtId: 'suburbs',
    gx: 6.0,
    gz: 24.4,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 5, z0: 22, x1: 6, z1: 24 },
    doorTile: { gx: 6, gz: 25 },
    interior: HOME_INTERIOR('西郊晴空别墅', '#7dd3fc'),
  },
  {
    id: 'mp_w_outer2',
    name: '西郊红叶农舍',
    asset: 'b_house_red',
    category: 'residence',
    districtId: 'suburbs',
    gx: 6.0,
    gz: 38.8,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 5, z0: 36, x1: 6, z1: 38 },
    doorTile: { gx: 6, gz: 39 },
    interior: HOME_INTERIOR('西郊红叶农舍', '#fda4af'),
  },
  {
    id: 'mp_s_a1',
    name: '南街暖阳联排',
    asset: 'b_townhouse_3',
    category: 'residence',
    districtId: 'suburbs',
    gx: 20.6,
    gz: 53.2,
    drawW: 86,
    halfW: 0.9,
    hUp: 3.0,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 20, z0: 51, x1: 21, z1: 52 },
    doorTile: { gx: 20, gz: 53 },
    interior: HOME_INTERIOR('南街暖阳联排', '#fde68a'),
  },
  {
    id: 'mp_s_a2',
    name: '南梧桐木屋',
    asset: 'b_house_wood',
    category: 'residence',
    districtId: 'suburbs',
    gx: 25.4,
    gz: 53.2,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 25, z0: 51, x1: 26, z1: 52 },
    doorTile: { gx: 25, gz: 53 },
    interior: HOME_INTERIOR('南梧桐木屋', '#fdba74'),
  },
  {
    id: 'mp_s_h1',
    name: '公园南畔蓝屋',
    asset: 'b_house_blue',
    category: 'residence',
    districtId: 'suburbs',
    gx: 36.2,
    gz: 53.2,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 35, z0: 51, x1: 37, z1: 52 },
    doorTile: { gx: 36, gz: 53 },
    interior: HOME_INTERIOR('公园南畔蓝屋', '#7dd3fc'),
  },
  {
    id: 'mp_s_h2',
    name: '公园南畔红屋',
    asset: 'b_house_red',
    category: 'residence',
    districtId: 'suburbs',
    gx: 40.4,
    gz: 53.2,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 40, z0: 51, x1: 41, z1: 52 },
    doorTile: { gx: 40, gz: 53 },
    interior: HOME_INTERIOR('公园南畔红屋', '#fda4af'),
  },
  {
    id: 'mp_s_th4',
    name: '南环林荫联排',
    asset: 'b_townhouse_4',
    category: 'residence',
    districtId: 'suburbs',
    gx: 44.4,
    gz: 53.2,
    drawW: 84,
    halfW: 0.9,
    hUp: 3.0,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 44, z0: 51, x1: 45, z1: 52 },
    doorTile: { gx: 44, gz: 53 },
    interior: HOME_INTERIOR('南环林荫联排', '#86efac'),
  },
  {
    id: 'mp_e_h1',
    name: '东堤杉木宅邸',
    asset: 'b_house_wood',
    category: 'residence',
    districtId: 'suburbs',
    gx: 51.4,
    gz: 21.8,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 51, z0: 20, x1: 52, z1: 21 },
    doorTile: { gx: 51, gz: 22 },
    interior: HOME_INTERIOR('东堤杉木宅邸', '#fdba74'),
  },
  {
    id: 'mp_e_h2',
    name: '东堤栗砖小楼',
    asset: 'b_house_brown',
    category: 'residence',
    districtId: 'suburbs',
    gx: 51.4,
    gz: 27.6,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 51, z0: 26, x1: 52, z1: 27 },
    doorTile: { gx: 51, gz: 28 },
    interior: HOME_INTERIOR('东堤栗砖小楼', '#fbbf24'),
  },
  {
    id: 'mp_e_a2',
    name: '星河畔红砖公馆',
    asset: 'b_townhouse_2',
    category: 'residence',
    districtId: 'suburbs',
    gx: 51.4,
    gz: 43.4,
    drawW: 86,
    halfW: 0.9,
    hUp: 3.0,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 51, z0: 41, x1: 52, z1: 43 },
    doorTile: { gx: 51, gz: 44 },
    interior: HOME_INTERIOR('星河畔红砖公馆', '#fca5a5'),
  },
  {
    id: 'mp_e_outer1',
    name: '运河东岸联排',
    asset: 'b_townhouse_1',
    category: 'residence',
    districtId: 'suburbs',
    gx: 58.6,
    gz: 24.4,
    drawW: 84,
    halfW: 0.9,
    hUp: 3.0,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 58, z0: 22, x1: 59, z1: 24 },
    doorTile: { gx: 58, gz: 25 },
    interior: HOME_INTERIOR('运河东岸联排', '#93c5fd'),
  },
  {
    id: 'mp_e_outer2',
    name: '运河东岸蓝瓦屋',
    asset: 'b_house_blue',
    category: 'residence',
    districtId: 'suburbs',
    gx: 58.6,
    gz: 39.2,
    drawW: 94,
    halfW: 1.0,
    hUp: 2.6,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: 58, z0: 37, x1: 59, z1: 39 },
    doorTile: { gx: 58, gz: 40 },
    interior: HOME_INTERIOR('运河东岸蓝瓦屋', '#7dd3fc'),
  },
];

const BUILDING_BY_ID = new Map<string, CityBuildingSpec>(CITY_BUILDINGS.map((b) => [b.id, b]));

/**
 * Precomputed 64x64 solid obstacle mask for Star City urban physics (shared identically by
 * backend A* pathfinding, spawn placement, and frontend Visitor A* / wall-sliding collision!):
 * - ALL 46 City Building `solidRect` walls
 * - Central Park Mirror Pond (34..36, 35..38)
 * - Central Roundabout Fountain Island (31, 31)
 */
const URBAN_SOLID_MASK = new Uint8Array(64 * 64);

function initUrbanSolidMask(): void {
  // 1. All City Building solid wall footprints
  for (const b of CITY_BUILDINGS) {
    const r = b.solidRect;
    for (let gz = Math.max(0, r.z0); gz <= Math.min(63, r.z1); gz += 1) {
      for (let gx = Math.max(0, r.x0); gx <= Math.min(63, r.x1); gx += 1) {
        URBAN_SOLID_MASK[gz * 64 + gx] = 1;
      }
    }
  }
  // 2. Central Park Mirror Pond water basin (34..36, 35..38)
  for (let gz = 35; gz <= 38; gz += 1) {
    for (let gx = 34; gx <= 36; gx += 1) {
      URBAN_SOLID_MASK[gz * 64 + gx] = 1;
    }
  }
  // 3. Central Roundabout landscaped fountain island center (31, 31)
  URBAN_SOLID_MASK[31 * 64 + 31] = 1;
  // 4. NW Angel Statue pedestal (24, 26) & Central Park Lakeside Gazebo footprint (38, 37)
  URBAN_SOLID_MASK[26 * 64 + 24] = 1;
  URBAN_SOLID_MASK[37 * 64 + 38] = 1;
}
initUrbanSolidMask();

/**
 * Returns true if integer tile `(gx, gz)` is a solid impassable Star City urban obstacle
 * (building wall, Mirror Pond water, Central Roundabout fountain island, or monument pedestal).
 */
export function isUrbanSolidObstacleTile(gx: number, gz: number): boolean {
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  if (ix < 0 || ix >= 64 || iz < 0 || iz >= 64) return true;
  return URBAN_SOLID_MASK[iz * 64 + ix] === 1;
}

/**
 * Returns true if integer tile `(gx, gz)` is a live motor-vehicle asphalt lane EXCLUDING
 * pedestrian zebra crosswalks (used as a soft A* cost bias so citizens naturally prefer
 * sidewalks, cobblestone promenades, and zebra crosswalks instead of jaywalking!).
 */
export function isUrbanAsphaltLaneTile(gx: number, gz: number): boolean {
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  if (ix < 0 || ix >= 64 || iz < 0 || iz >= 64) return false;

  const onVMain = ix >= 30 && ix <= 32;
  const onHMain = iz >= 30 && iz <= 32;
  const inRing = ix >= 15 && ix <= 48 && iz >= 15 && iz <= 48;
  const onVRing = inRing && (ix === 15 || ix === 16 || ix === 47 || ix === 48);
  const onHRing = inRing && (iz === 15 || iz === 16 || iz === 47 || iz === 48);
  if (!onVMain && !onHMain && !onVRing && !onHRing) return false;

  // Zebra crosswalks right next to intersections & roundabout approaches have ZERO penalty!
  const isCrosswalk =
    (onVMain && (iz === 28 || iz === 34 || iz === 14 || iz === 17 || iz === 46 || iz === 49)) ||
    (onHMain && (ix === 28 || ix === 34 || ix === 14 || ix === 17 || ix === 46 || ix === 49)) ||
    (onVRing && (iz === 29 || iz === 33 || iz === 17 || iz === 46)) ||
    (onHRing && (ix === 29 || ix === 33 || ix === 17 || ix === 46));

  return !isCrosswalk;
}

export function getCityBuildingById(id: string): CityBuildingSpec | undefined {
  return BUILDING_BY_ID.get(id);
}

export function findCityBuildingNear(
  gx: number,
  gz: number,
  maxDist = 1.6,
): CityBuildingSpec | null {
  let best: CityBuildingSpec | null = null;
  let bestDist = maxDist;
  for (const b of CITY_BUILDINGS) {
    if (!b.permanent) continue;
    const d = Math.hypot(gx - b.gx, gz - b.gz);
    if (d <= bestDist) {
      bestDist = d;
      best = b;
    }
  }
  return best;
}

/** Metro rapid transit stations reachable from inside Star City Metro Station! */
export const STAR_CITY_METRO_STATIONS: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly district: string;
  readonly gx: number;
  readonly gz: number;
  readonly color: string;
}> = [
  {
    id: 'metro_commercial',
    name: '商业步行街站',
    district: '商业步行街',
    gx: 24,
    gz: 36,
    color: '#fda4af',
  },
  {
    id: 'metro_financial',
    name: '金融中心站',
    district: '金融中心',
    gx: 24,
    gz: 29,
    color: '#93c5fd',
  },
  {
    id: 'metro_municipal',
    name: '市政医疗区站',
    district: '市政医疗区',
    gx: 39,
    gz: 25,
    color: '#fbbf24',
  },
  {
    id: 'metro_park',
    name: '中央公园镜湖站',
    district: '中央公园',
    gx: 37,
    gz: 39,
    color: '#4ade80',
  },
  {
    id: 'metro_waterfront',
    name: '星河水岸东站',
    district: '梧桐住宅与运河区',
    gx: 52,
    gz: 38,
    color: '#38bdf8',
  },
  {
    id: 'metro_library',
    name: '北郊图书馆站',
    district: '梧桐住宅与运河区',
    gx: 37,
    gz: 14,
    color: '#c4b5fd',
  },
];

// ============================================================================
// DYNAMIC LIVE-STRUCTURE INTERIOR SYNTHESIS (100% Enterable Buildings!)
// ============================================================================

const LIVE_BLUEPRINT_INTERIOR_CONFIG: Record<
  BlueprintId,
  {
    readonly suffix: string;
    readonly category: CityBuildingCategory;
    readonly asset: string;
    readonly meta: CityBuildingInteriorMeta;
  }
> = {
  shelter: {
    suffix: '恒温都市公寓',
    category: 'residence',
    asset: 'b_house_red',
    meta: {
      theme: 'cozy_home',
      tagline: '由星城居民自主营建的现代恒温公寓，地暖充沛、家具温馨齐全。',
      openingHours: '住户全天居住 · 访客可敲门参观',
      warmthBonus: 12,
      floorColor: '#8f6b4b',
      floorAccent: '#7c5b3e',
      wallColor: '#3b3346',
      accentColor: '#fbbf24',
      services: ['全屋恒温地暖', '私人储物衣柜', '舒眠卧室床铺'],
      visitorActionLabel: '在客厅暖炉边烤手小憩',
      visitorActionToast: '屋内地暖融融，窗台上的绿植生机勃勃，令人倍感踏实温馨。',
    },
  },
  shop_stall: {
    suffix: '街角精品商铺',
    category: 'commerce',
    asset: 'b_convenience',
    meta: {
      theme: 'dept_mall',
      tagline: '居民自营的社区精品零售店，明码标价供应现烤餐食、建材与日用好物。',
      openingHours: '24 小时自助收银',
      warmthBonus: 9,
      floorColor: '#c9a67d',
      floorAccent: '#b59269',
      wallColor: '#2a3441',
      accentColor: '#fde047',
      services: ['现烤美食专柜', '都市建材货架', '星元银币即时结算'],
      visitorActionLabel: '浏览今日店主精选特惠',
      visitorActionToast: '货架陈列井井有条，电子价签实时显示店主最新挂牌库存！',
    },
  },
  storage: {
    suffix: '智慧云仓便利店',
    category: 'commerce',
    asset: 'b_fresh_mart',
    meta: {
      theme: 'dept_mall',
      tagline: '配备温控货架与智能门禁的街区仓储中心，保障商会供应链高效周转。',
      openingHours: '06:00 - 24:00',
      warmthBonus: 8,
      floorColor: '#64748b',
      floorAccent: '#526075',
      wallColor: '#1e293b',
      accentColor: '#38bdf8',
      services: ['重型立体货架', '冷链周转箱', '门禁安全托管'],
      visitorActionLabel: '查看仓储物流周转看板',
      visitorActionToast: '智能云仓指示灯规律闪烁，一箱箱城市物资整齐码放。',
    },
  },
  workbench: {
    suffix: '创客设计工坊',
    category: 'landmark',
    asset: 'b_studio',
    meta: {
      theme: 'trading_floor',
      tagline: '配备精密数控台与锻造工具的城市创客空间，设计师与工程师在此打磨精品装备。',
      openingHours: '08:00 - 23:00',
      warmthBonus: 9,
      floorColor: '#475569',
      floorAccent: '#3b4758',
      wallColor: '#1e293b',
      accentColor: '#60a5fa',
      services: ['精密工具加工台', '防寒服饰裁剪区', '建筑蓝图绘图桌'],
      visitorActionLabel: '观摩创客工坊精密打磨',
      visitorActionToast: '加工台火花微闪，桌面上铺满了星城新街区的施工蓝图！',
    },
  },
  campfire: {
    suffix: '暖炉街食餐吧',
    category: 'dining',
    asset: 'p_truck_ramen',
    meta: {
      theme: 'cozy_cafe',
      tagline: '热气腾腾的街头暖炉美食棚，寒夜里为往来行人提供炭火热汤与现烤麦香。',
      openingHours: '全天候热炉供应',
      warmthBonus: 14,
      floorColor: '#9a7453',
      floorAccent: '#856244',
      wallColor: '#382621',
      accentColor: '#fb923c',
      services: ['炭火现煎牛排台', '黄油可颂烘炉', '围炉夜话高脚凳'],
      visitorActionLabel: '围在暖炉旁喝碗热汤',
      visitorActionToast: '热腾腾的浓汤下肚，连寒潮暴雪的凉意都被一扫而空！',
    },
  },
  farm_plot: {
    suffix: '都市生态阳光农圃',
    category: 'park',
    asset: 'b_flower_shop',
    meta: {
      theme: 'conservatory',
      tagline: '采用滴灌喷淋的社区有机阳光种植棚，源源不断为商业街烘焙坊供应新鲜麦穗。',
      openingHours: '06:00 - 20:00',
      warmthBonus: 7,
      floorColor: '#6f8f6b',
      floorAccent: '#5d7c59',
      wallColor: '#233b35',
      accentColor: '#4ade80',
      services: ['有机金麦培育槽', '自动恒湿喷灌', '鲜穗采收篮'],
      visitorActionLabel: '俯身查看有机麦苗长势',
      visitorActionToast: '金色麦穗饱满垂首，散发着清新的阳光与泥土芬芳。',
    },
  },
  bank: {
    suffix: '商业银行分行',
    category: 'bank',
    asset: 'b_grand_bank',
    meta: {
      theme: 'marble_bank',
      tagline: '持牌经营的社区商业银行网点，提供星元银币存兑与足额准备金银行券发行。',
      openingHours: '08:00 - 22:00',
      warmthBonus: 10,
      floorColor: '#d4ccb8',
      floorAccent: '#bfb59e',
      wallColor: '#27364c',
      accentColor: '#93c5fd',
      services: ['星元银币存兑', '银行券即时签发', '信用准备金审计'],
      visitorActionLabel: '咨询分行储蓄业务',
      visitorActionToast: '柜员微笑着展示了足额银币准备金凭证，存取款自由畅通。',
    },
  },
  market_hall: {
    suffix: '大宗商品交易分厅',
    category: 'exchange',
    asset: 'b_corp_wide',
    meta: {
      theme: 'trading_floor',
      tagline: '区域大宗物资连续竞价交易大厅，实时撮合建材、精铁与民生物资买卖盘。',
      openingHours: '全天候连续竞价',
      warmthBonus: 9,
      floorColor: '#243447',
      floorAccent: '#1d2b3b',
      wallColor: '#111b29',
      accentColor: '#fde047',
      services: ['电子订单簿', '自动撮合交割', '大宗行情播报'],
      visitorActionLabel: '查看分厅实时买卖盘口',
      visitorActionToast: '电子屏上买单与卖单实时跳动，市场流动性十分充沛！',
    },
  },
  mint: {
    suffix: '精密铸币局',
    category: 'landmark',
    asset: 'b_corp_hq',
    meta: {
      theme: 'trading_floor',
      tagline: '高安全等级贵金属熔炼与铸币车间，将金银原矿压铸为带防伪印记的法定硬币。',
      openingHours: '08:00 - 22:00',
      warmthBonus: 11,
      floorColor: '#334155',
      floorAccent: '#283548',
      wallColor: '#172130',
      accentColor: '#facc15',
      services: ['白银标准铸币机', '黄金精炼压印台', '成色光学检测'],
      visitorActionLabel: '隔着防爆玻璃观看压币',
      visitorActionToast: '沉甸甸的崭新星元银币从压印机滑落，清脆悦耳！',
    },
  },
  treasury: {
    suffix: '商会公共金库',
    category: 'civic',
    asset: 'b_city_hall',
    meta: {
      theme: 'marble_bank',
      tagline: '存放商会公共税收与城市建设基金的坚固金库，账目对理事会公开透明。',
      openingHours: '全天候安保值守',
      warmthBonus: 9,
      floorColor: '#cbbba0',
      floorAccent: '#baa98c',
      wallColor: '#3a272a',
      accentColor: '#fbbf24',
      services: ['商会税收金库', '市政专项拨款台', '双重门禁审计'],
      visitorActionLabel: '查阅公共财政收支公示',
      visitorActionToast: '公示栏清晰记录着每一笔交易税与城建基金流向。',
    },
  },
  law_stele: {
    suffix: '街区市民法典亭',
    category: 'civic',
    asset: 'b_clock_tower',
    meta: {
      theme: 'civic_hall',
      tagline: '向全体市民与访客公开展示现行街区公约、商业契约准则与治安条例的数字阅览室。',
      openingHours: '全天候开放阅览',
      warmthBonus: 8,
      floorColor: '#cbbba0',
      floorAccent: '#baa98c',
      wallColor: '#2d2838',
      accentColor: '#c4b5fd',
      services: ['现行法案触控屏', '市民契约范本', '违约举报指南'],
      visitorActionLabel: '在触控屏翻阅星城公约',
      visitorActionToast: '屏幕上清晰列出了各商会共同签署的星城市民守则。',
    },
  },
  price_board: {
    suffix: '金融行情资讯亭',
    category: 'exchange',
    asset: 'b_press_hq',
    meta: {
      theme: 'trading_floor',
      tagline: '直连星城商品交易所的街角行情服务室，方便市民随时掌握全城最新物价指数。',
      openingHours: '24 小时实时同步',
      warmthBonus: 8,
      floorColor: '#28394c',
      floorAccent: '#213040',
      wallColor: '#131f2e',
      accentColor: '#38bdf8',
      services: ['实时物价指数屏', '商车到港倒计时', '套利价差速查'],
      visitorActionLabel: '刷新今日星城物价指数',
      visitorActionToast: '大屏同步显示了原木、石料、小麦与可颂的最新成交均价！',
    },
  },
  watchtower: {
    suffix: '街区治安联防站',
    category: 'police',
    asset: 'b_police',
    meta: {
      theme: 'police_hq',
      tagline: '守护社区平安的智慧警务站，配备全天候自动警戒雷达与快速出警值班室。',
      openingHours: '24 小时联防执勤',
      warmthBonus: 9,
      floorColor: '#394b5e',
      floorAccent: '#304050',
      wallColor: '#1b2838',
      accentColor: '#38bdf8',
      services: ['自动防卫监控屏', '社区巡逻签到簿', '紧急避险服务'],
      visitorActionLabel: '查看本街区今日治安评级',
      visitorActionToast: '监控大屏显示绿灯：本街区今日治安评级为「优 · 零治安警情」。',
    },
  },
  boundary_stone: {
    suffix: '街区自治服务站',
    category: 'civic',
    asset: 'b_city_hall',
    meta: {
      theme: 'civic_hall',
      tagline: '标志商会自治街区范围的社区服务中心，记录着街区建设者与邻里公约。',
      openingHours: '08:00 - 21:00',
      warmthBonus: 8,
      floorColor: '#cbbba0',
      floorAccent: '#baa98c',
      wallColor: '#3a272a',
      accentColor: '#fbbf24',
      services: ['街区地界档案', '商会成员名录', '社区便民服务'],
      visitorActionLabel: '翻阅本街区建设纪念册',
      visitorActionToast: '纪念册里记录了居民们一砖一瓦共建现代星城的历程。',
    },
  },
  wall: {
    suffix: '街区防风廊亭',
    category: 'landmark',
    asset: 'b_clock_tower',
    meta: {
      theme: 'waterfront_lounge',
      tagline: '为街区遮挡寒潮北风的景观连廊，供过往行人在风雪天歇脚避寒。',
      openingHours: '全天候开放',
      warmthBonus: 7,
      floorColor: '#64748b',
      floorAccent: '#475569',
      wallColor: '#1e293b',
      accentColor: '#94a3b8',
      services: ['防风避雪长廊', '路标导览牌'],
      visitorActionLabel: '在连廊长椅稍作歇息',
      visitorActionToast: '连廊稳稳挡住了外头的寒风，格外安静舒适。',
    },
  },
  gate: {
    suffix: '街区迎宾门楼',
    category: 'landmark',
    asset: 'b_clock_tower',
    meta: {
      theme: 'civic_hall',
      tagline: '连接内外街区的现代门廊值班室，记录每日出入物流与访客动态。',
      openingHours: '全天候通行',
      warmthBonus: 8,
      floorColor: '#64748b',
      floorAccent: '#475569',
      wallColor: '#1e293b',
      accentColor: '#fde047',
      services: ['通行门禁控制', '街区导览地图'],
      visitorActionLabel: '查看街区迎宾导览图',
      visitorActionToast: '导览图清晰标注了通往金融区、商业步行街与中央公园的捷径。',
    },
  },
};

export const DYNAMIC_BUILDING_PREFIX = 'struct:';

export function makeDynamicBuildingId(structureId: string): string {
  return `${DYNAMIC_BUILDING_PREFIX}${structureId}`;
}

export function parseDynamicStructureId(buildingId: string): string | null {
  return buildingId.startsWith(DYNAMIC_BUILDING_PREFIX)
    ? buildingId.slice(DYNAMIC_BUILDING_PREFIX.length)
    : null;
}

/**
 * Synthesizes a complete, enterable `CityBuildingSpec` for ANY live citizen-built `StructureEntity`
 * so 100% of buildings on the map (both Masterplan landmarks/homes AND dynamic AI structures!)
 * can be walked up to and entered seamlessly!
 */
export function synthesizeLiveStructureBuildingSpec(
  structure: PublicStructureSummary,
): CityBuildingSpec {
  const cfg = LIVE_BLUEPRINT_INTERIOR_CONFIG[structure.blueprint];
  const inCore =
    structure.gx >= 17 && structure.gx <= 46 && structure.gz >= 17 && structure.gz <= 46;
  const districtId: CityDistrictId = !inCore
    ? 'suburbs'
    : structure.gx <= 31
      ? structure.gz <= 31
        ? 'financial'
        : 'commercial'
      : structure.gz <= 31
        ? 'municipal'
        : 'park';
  const displayName =
    structure.blueprint === 'bank' && structure.bankName
      ? structure.bankName
      : `${structure.ownerName}的${cfg.suffix}`;

  // Pick a guaranteed open walkable doorstep tile immediately south (or adjacent) to `(structure.gx, structure.gz)`
  const candidateDoors: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: structure.gx, gz: structure.gz + 1 },
    { gx: structure.gx + 1, gz: structure.gz },
    { gx: structure.gx - 1, gz: structure.gz },
    { gx: structure.gx, gz: structure.gz - 1 },
  ];
  let doorTile = { gx: structure.gx, gz: Math.min(62, structure.gz + 1) };
  for (const cand of candidateDoors) {
    if (
      cand.gx >= 1 &&
      cand.gx <= 62 &&
      cand.gz >= 1 &&
      cand.gz <= 62 &&
      !isUrbanSolidObstacleTile(cand.gx, cand.gz)
    ) {
      doorTile = cand;
      break;
    }
  }

  return {
    id: makeDynamicBuildingId(structure.id),
    name: displayName,
    asset: cfg.asset,
    category: cfg.category,
    districtId,
    gx: structure.gx + 0.5,
    gz: structure.gz + 0.85,
    drawW: 96,
    halfW: 0.8,
    hUp: 1.2,
    label: displayName,
    labelColor: cfg.meta.accentColor,
    warmGlow: true,
    permanent: false,
    solidRect: { x0: structure.gx, z0: structure.gz, x1: structure.gx, z1: structure.gz },
    doorTile,
    interior: cfg.meta,
  };
}

// ============================================================================
// STAR CITY CITIZEN SOCIETY REGISTRY (Real Careers, Workplaces, Homes & Shifts!)
// ============================================================================

export interface CitizenCivicProfile {
  readonly occupation: string;
  readonly workBuildingId: string;
  readonly secondaryVenueId: string;
  readonly homeBuildingId: string;
  readonly lunchBuildingId: string;
  readonly eveningBuildingId: string;
  readonly workActionLabel: string;
  readonly eveningActionLabel: string;
  readonly sleepStartHour: number;
  readonly sleepEndHour: number;
}

const SEEDED_CITIZEN_PROFILES: Readonly<Record<string, CitizenCivicProfile>> = {
  周明轩: {
    occupation: '星城中央银行行长 · 投行家',
    workBuildingId: 'mp_grand_bank',
    secondaryVenueId: 'mp_corp_wide',
    homeBuildingId: 'mp_ne_h1',
    lunchBuildingId: 'mp_cafe',
    eveningBuildingId: 'mp_waterfront_pier',
    workActionLabel: '在中央银行审阅信贷与牌价',
    eveningActionLabel: '在星河水岸露台品酒洽谈',
    sleepStartHour: 23.0,
    sleepEndHour: 6.8,
  },
  顾萤火: {
    occupation: '《星城晨报》总编辑',
    workBuildingId: 'mp_press_hq',
    secondaryVenueId: 'mp_bookstore',
    homeBuildingId: 'mp_n_h2',
    lunchBuildingId: 'mp_cafe',
    eveningBuildingId: 'mp_bookstore',
    workActionLabel: '在晨报社撰写今日头版专稿',
    eveningActionLabel: '在萤火书店主持读书沙龙',
    sleepStartHour: 23.2,
    sleepEndHour: 7.0,
  },
  林致远: {
    occupation: '首席城市规划建筑师',
    workBuildingId: 'mp_corp_hq',
    secondaryVenueId: 'mp_city_hall',
    homeBuildingId: 'mp_w_a1',
    lunchBuildingId: 'mp_bakery',
    eveningBuildingId: 'mp_library',
    workActionLabel: '在 AI 创新大厦绘制城建蓝图',
    eveningActionLabel: '在星城图书馆查阅建筑图集',
    sleepStartHour: 22.5,
    sleepEndHour: 6.5,
  },
  苏青禾: {
    occupation: '晨光烘焙坊主理主厨',
    workBuildingId: 'mp_bakery',
    secondaryVenueId: 'mp_dept_store',
    homeBuildingId: 'mp_s_a1',
    lunchBuildingId: 'mp_bakery',
    eveningBuildingId: 'mp_flower_shop',
    workActionLabel: '在晨光烘焙坊现烤黄油可颂',
    eveningActionLabel: '在花艺温室挑选香草与鲜花',
    sleepStartHour: 22.0,
    sleepEndHour: 6.0,
  },
  雷震岳: {
    occupation: '星城警署总警司',
    workBuildingId: 'mp_police',
    secondaryVenueId: 'mp_city_hall',
    homeBuildingId: 'mp_e_h1',
    lunchBuildingId: 'mp_ramen',
    eveningBuildingId: 'mp_gym',
    workActionLabel: '在星城警署统筹全城治安巡防',
    eveningActionLabel: '在健身会所进行体能训练',
    sleepStartHour: 23.0,
    sleepEndHour: 6.2,
  },
  '赤鸦·K': {
    occupation: '赤鸦爵士酒馆主理人',
    workBuildingId: 'mp_night_bar',
    secondaryVenueId: 'mp_cinema',
    homeBuildingId: 'mp_w_h2',
    lunchBuildingId: 'mp_ramen',
    eveningBuildingId: 'mp_night_bar',
    workActionLabel: '在爵士酒馆清点窖藏与暗巷情报',
    eveningActionLabel: '在赤鸦爵士酒馆驻场调酒迎客',
    sleepStartHour: 1.5,
    sleepEndHour: 8.5,
  },
  石岩川: {
    occupation: '贵金属铸造与大宗总工',
    workBuildingId: 'mp_corp_wide',
    secondaryVenueId: 'mp_corp_hq',
    homeBuildingId: 'mp_n_th1',
    lunchBuildingId: 'mp_ramen',
    eveningBuildingId: 'mp_gazebo_lake',
    workActionLabel: '在商品交易所盯盘金银大宗交割',
    eveningActionLabel: '在镜湖观景茶亭品茗歇息',
    sleepStartHour: 22.5,
    sleepEndHour: 6.3,
  },
  陆沉舟: {
    occupation: '星城急诊医护与安保主管',
    workBuildingId: 'mp_hospital',
    secondaryVenueId: 'mp_pharmacy',
    homeBuildingId: 'mp_e_a2',
    lunchBuildingId: 'mp_ne_cafe',
    eveningBuildingId: 'mp_waterfront_pier',
    workActionLabel: '在星城医院急诊中心值守巡诊',
    eveningActionLabel: '在星河水岸露台夜间巡视',
    sleepStartHour: 0.5,
    sleepEndHour: 7.2,
  },
};

export const EXTRA_RESIDENCE_POOL: readonly string[] = [
  'mp_n_th2',
  'mp_n_th3',
  'mp_n_th4',
  'mp_n_h3',
  'mp_n_th5',
  'mp_ne_h2',
  'mp_ne_apt',
  'mp_w_a2',
  'mp_w_outer1',
  'mp_w_outer2',
  'mp_s_a2',
  'mp_s_h1',
  'mp_s_h2',
  'mp_s_th4',
  'mp_e_h2',
  'mp_e_outer1',
  'mp_e_outer2',
  'mp_hotel',
];

function hashStr32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministically resolves a real metropolitan career, workplace, apartment address,
 * dining venue, and sleep window for ANY citizen (seeded OR newly created / external Agent!).
 */
export function resolveCitizenCivicProfile(
  name: string,
  agentId: string,
  archetype: string,
): CitizenCivicProfile {
  const seeded = SEEDED_CITIZEN_PROFILES[name];
  if (seeded) return seeded;

  const h = hashStr32(`${agentId}:${name}`);
  const homeBuildingId = EXTRA_RESIDENCE_POOL[h % EXTRA_RESIDENCE_POOL.length] ?? 'mp_hotel';
  const lunchPool = ['mp_bakery', 'mp_cafe', 'mp_ramen', 'mp_ne_cafe'] as const;
  const eveningPool = [
    'mp_night_bar',
    'mp_cinema',
    'mp_bookstore',
    'mp_gym',
    'mp_gazebo_lake',
    'mp_waterfront_pier',
  ] as const;
  const lunchBuildingId = lunchPool[h % lunchPool.length]!;
  const eveningBuildingId = eveningPool[(h >>> 3) % eveningPool.length]!;

  if (/投行|金融|银行|交易|商/.test(archetype)) {
    return {
      occupation: '星城金融证券分析师',
      workBuildingId: h % 2 === 0 ? 'mp_corp_wide' : 'mp_grand_bank',
      secondaryVenueId: 'mp_dept_store',
      homeBuildingId,
      lunchBuildingId,
      eveningBuildingId,
      workActionLabel: '在金融大厅分析盘口与套利策',
      eveningActionLabel: '下班后在都市商圈社交小聚',
      sleepStartHour: 23.0,
      sleepEndHour: 6.8,
    };
  }
  if (/治安|法典|立法|警|市政/.test(archetype)) {
    return {
      occupation: '市政议会法务专员',
      workBuildingId: h % 2 === 0 ? 'mp_city_hall' : 'mp_police',
      secondaryVenueId: 'mp_library',
      homeBuildingId,
      lunchBuildingId,
      eveningBuildingId,
      workActionLabel: '在市政厅核查市民公约与提案',
      eveningActionLabel: '傍晚在文化街区阅读交流',
      sleepStartHour: 22.8,
      sleepEndHour: 6.5,
    };
  }
  if (/建筑|建设|工坊|规划|匠/.test(archetype)) {
    return {
      occupation: '都市营造与创客工程师',
      workBuildingId: 'mp_corp_hq',
      secondaryVenueId: 'mp_dept_store',
      homeBuildingId,
      lunchBuildingId,
      eveningBuildingId,
      workActionLabel: '在 AI 创新大厦研发街区设施',
      eveningActionLabel: '傍晚在街区考察景观与休憩',
      sleepStartHour: 22.5,
      sleepEndHour: 6.5,
    };
  }
  if (/主厨|烘焙|餐|食|农/.test(archetype)) {
    return {
      occupation: '星城创意料理师',
      workBuildingId: h % 2 === 0 ? 'mp_cafe' : 'mp_ramen',
      secondaryVenueId: 'mp_bakery',
      homeBuildingId,
      lunchBuildingId,
      eveningBuildingId,
      workActionLabel: '在餐厅料理台研发当季热食',
      eveningActionLabel: '傍晚逛花艺温室与书店放松',
      sleepStartHour: 22.2,
      sleepEndHour: 6.2,
    };
  }
  if (/独行|枭雄|叛逆|地下|客/.test(archetype)) {
    return {
      occupation: '自由情报经纪人',
      workBuildingId: 'mp_night_bar',
      secondaryVenueId: 'mp_cinema',
      homeBuildingId,
      lunchBuildingId,
      eveningBuildingId: 'mp_night_bar',
      workActionLabel: '在商业暗巷与酒馆搜集风声',
      eveningActionLabel: '深夜在爵士酒馆卡座密谈',
      sleepStartHour: 1.2,
      sleepEndHour: 8.2,
    };
  }

  return {
    occupation: `${archetype || '星城自由职业者'}`,
    workBuildingId: 'mp_bookstore',
    secondaryVenueId: 'mp_cafe',
    homeBuildingId,
    lunchBuildingId,
    eveningBuildingId,
    workActionLabel: '在人文街区开展自由创作与交流',
    eveningActionLabel: '傍晚在公园与商业街漫步交友',
    sleepStartHour: 22.8,
    sleepEndHour: 6.8,
  };
}

export function isWithinSleepWindow(
  hour: number,
  sleepStartHour: number,
  sleepEndHour: number,
): boolean {
  if (sleepStartHour <= sleepEndHour) {
    return hour >= sleepStartHour && hour < sleepEndHour;
  }
  return hour >= sleepStartHour || hour < sleepEndHour;
}
