/**
 * Original chibi mascot for ShareTheFun, drawn as inline SVG so it stays crisp
 * at any size and carries no external asset or licensing baggage.
 */
export function AnimeMascot({ className }: { className?: string }) {
  const petalAngles = [0, 72, 144, 216, 288];

  return (
    <svg
      viewBox="0 0 260 260"
      role="img"
      aria-label="ShareTheFun 看板娘"
      className={className}
      xmlns="http://www.w3.org/2000/svg"
    >
      <g stroke="#3b2328" strokeWidth={5} strokeLinejoin="round" strokeLinecap="round">
        {/* cat ears */}
        <path d="M70 88 L48 16 Q46 8 55 12 L112 48 Z" fill="#FF9A7B" />
        <path d="M72 72 L60 34 L94 52 Z" fill="#FFB3C6" strokeWidth={3.5} />
        <path d="M190 88 L212 16 Q214 8 205 12 L148 48 Z" fill="#FF9A7B" />
        <path d="M188 72 L200 34 L166 52 Z" fill="#FFB3C6" strokeWidth={3.5} />

        {/* back hair */}
        <ellipse cx="130" cy="128" rx="94" ry="84" fill="#FF9A7B" />

        {/* hoodie */}
        <path d="M34 260 C34 220 72 202 130 202 C188 202 226 220 226 260 Z" fill="#FF7A59" />
        <path d="M92 206 C104 220 116 224 130 224 C144 224 156 220 168 206" fill="none" strokeWidth={4} />

        {/* neck */}
        <rect x="112" y="188" width="36" height="34" rx="12" fill="#FFE4D1" />

        {/* head */}
        <ellipse cx="130" cy="124" rx="76" ry="70" fill="#FFEAD9" />

        {/* blush */}
        <ellipse cx="74" cy="157" rx="13" ry="7" fill="#FFB3C6" stroke="none" opacity="0.85" />
        <ellipse cx="186" cy="157" rx="13" ry="7" fill="#FFB3C6" stroke="none" opacity="0.85" />

        {/* left eye */}
        <ellipse cx="98" cy="136" rx="16" ry="20" fill="#4A2530" strokeWidth={4} />
        <ellipse cx="98" cy="139" rx="11" ry="12" fill="#FF7A8F" stroke="none" />
        <ellipse cx="98" cy="139" rx="5" ry="7" fill="#3B2328" stroke="none" />
        <circle cx="93" cy="127" r="5" fill="#fffdfa" stroke="none" />
        <circle cx="104" cy="145" r="2.5" fill="#fffdfa" stroke="none" />
        <path d="M81 122 Q98 110 115 121" fill="none" strokeWidth={5} />

        {/* right eye */}
        <ellipse cx="162" cy="136" rx="16" ry="20" fill="#4A2530" strokeWidth={4} />
        <ellipse cx="162" cy="139" rx="11" ry="12" fill="#FF7A8F" stroke="none" />
        <ellipse cx="162" cy="139" rx="5" ry="7" fill="#3B2328" stroke="none" />
        <circle cx="157" cy="127" r="5" fill="#fffdfa" stroke="none" />
        <circle cx="168" cy="145" r="2.5" fill="#fffdfa" stroke="none" />
        <path d="M145 122 Q162 110 179 121" fill="none" strokeWidth={5} />

        {/* eyebrows */}
        <path d="M86 102 Q98 96 110 101" fill="none" strokeWidth={4} />
        <path d="M150 101 Q162 96 174 102" fill="none" strokeWidth={4} />

        {/* nose */}
        <ellipse cx="130" cy="148" rx="3" ry="2" fill="#E8A08F" stroke="none" />

        {/* smiling mouth with a tiny fang */}
        <path d="M117 158 Q130 176 143 158 Z" fill="#FF7A8F" strokeWidth={4} />
        <path d="M119 160 L124 169 L129 161 Z" fill="#fffdfa" strokeWidth={2.5} />

        {/* side locks */}
        <path d="M52 112 C46 142 52 170 66 184 C62 156 64 132 72 114 Z" fill="#FF9A7B" />
        <path d="M208 112 C214 142 208 170 194 184 C198 156 196 132 188 114 Z" fill="#FF9A7B" />

        {/* bangs */}
        <path
          d="M54 116 C54 68 88 44 130 44 C172 44 206 68 206 116 C188 100 170 86 158 64 C150 86 126 100 100 100 C82 100 64 106 54 116 Z"
          fill="#FF9A7B"
        />
        <path d="M92 64 Q116 50 142 54" fill="none" stroke="#FFD9C9" strokeWidth={6} />

        {/* ahoge */}
        <path d="M130 44 C124 24 138 10 152 16 C142 20 136 30 140 44 Z" fill="#FF9A7B" />

        {/* sakura hair pin */}
        <g transform="translate(194 88)">
          {petalAngles.map((deg) => (
            <ellipse
              key={deg}
              cx="0"
              cy="-10"
              rx="7"
              ry="10"
              fill="#FFB3C6"
              strokeWidth={3}
              transform={`rotate(${deg})`}
            />
          ))}
          <circle r="6" fill="#FFC857" strokeWidth={3} />
        </g>

        {/* ribbon bow */}
        <path d="M130 240 L102 226 Q94 240 102 254 Z" fill="#FFB3C6" strokeWidth={4} />
        <path d="M130 240 L158 226 Q166 240 158 254 Z" fill="#FFB3C6" strokeWidth={4} />
        <circle cx="130" cy="240" r="7" fill="#FF8FA3" strokeWidth={4} />
      </g>
    </svg>
  );
}
