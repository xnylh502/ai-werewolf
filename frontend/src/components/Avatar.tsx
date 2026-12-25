// 精雕桌游筹码/火漆纹章风格座位头像：
// 彻底告别简陋卡通圆脸，每个座位使用 curated 低饱和油画矿石色 + 独特几何/星象微雕纹样 + 衬线编号。

interface Props {
  seatId: number;
  size?: number;
  dim?: boolean;
}

// 12 套精心调校的低饱和复古矿石与油画色盘（严格避开霓虹紫与刺眼高饱和色）
const PALETTES: { bgA: string; bgB: string; ring: string; ink: string }[] = [
  { bgA: '#3b2b23', bgB: '#211713', ring: '#d4a36a', ink: '#f2e5d0' }, // 古铜赤陶
  { bgA: '#26342e', bgB: '#151e1a', ring: '#98b8a4', ink: '#e5eee8' }, // 苔藓松绿
  { bgA: '#26303a', bgB: '#141a21', ring: '#92b1c9', ink: '#e4edf4' }, // 雾蓝板岩
  { bgA: '#3a3222', bgB: '#201b12', ring: '#d8b774', ink: '#f4ebd6' }, // 琥珀胡桃
  { bgA: '#3a2524', bgB: '#211413', ring: '#cf8e84', ink: '#f2e2df' }, // 赭石绛红
  { bgA: '#243536', bgB: '#131d1e', ring: '#86b5b6', ink: '#e2eff0' }, // 青瓷深潭
  { bgA: '#333126', bgB: '#1c1a14', ring: '#beb485', ink: '#eeeadb' }, // 橄榄亚麻
  { bgA: '#382a20', bgB: '#1e1610', ring: '#d69f6e', ink: '#f2e5d8' }, // 暖桂雪松
  { bgA: '#2a2e33', bgB: '#17191c', ring: '#adb6c0', ink: '#eaedf0' }, // 铅灰银墨
  { bgA: '#332826', bgB: '#1c1514', ring: '#c79a8c', ink: '#f0e4e0' }, // 暖陶烟褐
  { bgA: '#293529', bgB: '#161e16', ring: '#9eb896', ink: '#e7efe5' }, // 鼠尾草绿
  { bgA: '#392e1f', bgB: '#201910', ring: '#dfb16c', ink: '#f5ead6' }, // 蜂蜜旧金
];

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII'];

function renderMotif(seatId: number, stroke: string) {
  const kind = (seatId - 1) % 8;
  switch (kind) {
    case 0: // 菱形星芒
      return (
        <g stroke={stroke} strokeWidth="0.9" fill="none" opacity="0.32">
          <polygon points="50,14 86,50 50,86 14,50" />
          <circle cx="50" cy="50" r="24" strokeDasharray="2 4" />
        </g>
      );
    case 1: // 双弧月环
      return (
        <g stroke={stroke} strokeWidth="0.9" fill="none" opacity="0.32">
          <circle cx="50" cy="50" r="34" strokeDasharray="6 4" />
          <path d="M 32 22 A 30 30 0 0 1 68 22" />
          <path d="M 32 78 A 30 30 0 0 0 68 78" />
        </g>
      );
    case 2: // 六角罗盘
      return (
        <g stroke={stroke} strokeWidth="0.9" fill="none" opacity="0.32">
          <polygon points="50,14 81,32 81,68 50,86 19,68 19,32" />
          <circle cx="50" cy="50" r="26" />
        </g>
      );
    case 3: // 交叉双菱
      return (
        <g stroke={stroke} strokeWidth="0.9" fill="none" opacity="0.32">
          <rect x="26" y="26" width="48" height="48" />
          <rect x="26" y="26" width="48" height="48" transform="rotate(45 50 50)" />
        </g>
      );
    case 4: // 太阳刻度
      return (
        <g stroke={stroke} strokeWidth="0.9" fill="none" opacity="0.34">
          <circle cx="50" cy="50" r="32" />
          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
            <line
              key={deg}
              x1="50"
              y1="14"
              x2="50"
              y2="21"
              transform={`rotate(${deg} 50 50)`}
            />
          ))}
        </g>
      );
    case 5: // 双圆交叠
      return (
        <g stroke={stroke} strokeWidth="0.9" fill="none" opacity="0.32">
          <circle cx="50" cy="44" r="24" />
          <circle cx="50" cy="56" r="24" />
        </g>
      );
    case 6: // 八角徽记
      return (
        <g stroke={stroke} strokeWidth="0.9" fill="none" opacity="0.32">
          <polygon points="36,16 64,16 84,36 84,64 64,84 36,84 16,64 16,36" />
          <circle cx="50" cy="50" r="23" strokeDasharray="3 3" />
        </g>
      );
    default: // 竖轴与弧
      return (
        <g stroke={stroke} strokeWidth="0.9" fill="none" opacity="0.32">
          <circle cx="50" cy="50" r="33" />
          <ellipse cx="50" cy="50" rx="18" ry="33" />
          <line x1="17" y1="50" x2="83" y2="50" />
        </g>
      );
  }
}

export function Avatar({ seatId, size = 76, dim = false }: Props) {
  const palette = PALETTES[(seatId - 1) % PALETTES.length];
  const gradId = `medallion-g-${seatId}`;
  const roman = ROMAN[seatId - 1] ?? String(seatId);

  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      style={{ opacity: dim ? 0.45 : 1, transition: 'opacity 240ms ease', display: 'block' }}
      aria-hidden
    >
      <defs>
        <radialGradient id={gradId} cx="38%" cy="30%" r="72%">
          <stop offset="0%" stopColor={palette.bgA} />
          <stop offset="100%" stopColor={palette.bgB} />
        </radialGradient>
      </defs>

      {/* 筹码底盘 */}
      <circle cx="50" cy="50" r="47" fill={`url(#${gradId})`} />

      {/* 极细同心雕刻环 */}
      <circle cx="50" cy="50" r="46" fill="none" stroke={palette.ring} strokeWidth="1.2" opacity="0.55" />
      <circle cx="50" cy="50" r="41" fill="none" stroke={palette.ring} strokeWidth="0.6" opacity="0.28" />

      {/* 专属几何微雕 */}
      {renderMotif(seatId, palette.ring)}

      {/* 顶端点缀 */}
      <circle cx="50" cy="11" r="1.4" fill={palette.ring} opacity="0.7" />

      {/* 衬线数字主徽 */}
      <text
        x="50"
        y="55"
        textAnchor="middle"
        fill={palette.ink}
        style={{
          fontFamily: 'var(--font-serif)',
          fontSize: seatId >= 10 ? '26px' : '30px',
          fontWeight: 600,
          letterSpacing: '0.02em',
        }}
      >
        {seatId}
      </text>

      {/* 底部罗马序号铭文 */}
      <text
        x="50"
        y="74"
        textAnchor="middle"
        fill={palette.ring}
        opacity="0.78"
        style={{
          fontFamily: 'var(--font-serif)',
          fontSize: '9px',
          letterSpacing: '0.16em',
        }}
      >
        {roman}
      </text>
    </svg>
  );
}
