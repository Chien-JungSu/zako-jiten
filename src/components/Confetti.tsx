import { useEffect, useRef } from "react";

/**
 * 彩帶噴發特效（導覽「完成」頁）：從畫面左下、右下兩角往上斜噴，受重力落下、翻轉、淡出，約 3.5 秒結束。
 * 只畫在一張不接收滑鼠的 canvas 上，不影響操作；系統設定「減少動態效果」時不播放。
 */
export function Confetti({ count = 160 }: { count?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const fit = () => {
      cv.width = window.innerWidth * dpr;
      cv.height = window.innerHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    fit();
    window.addEventListener("resize", fit);
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue("--accent").trim() || "#f27a72";
    const colors = [accent, "#ffd166", "#06d6a0", "#4cc9f0", "#b388ff", "#ff8fab", "#ffffff"];
    const W = window.innerWidth;
    const H = window.innerHeight;
    type P = { x: number; y: number; vx: number; vy: number; w: number; h: number; rot: number; vr: number; flip: number; vf: number; color: string; round: boolean; delay: number };
    const parts: P[] = [];
    for (let i = 0; i < count; i++) {
      const left = i % 2 === 0;
      // 兩門砲：左下往右上、右下往左上，角度與速度隨機
      const ang = ((left ? -60 : -120) + (Math.random() - 0.5) * 36) * (Math.PI / 180);
      const sp = (0.75 + Math.random() * 0.55) * Math.min(1, H / 700) * 22;
      parts.push({
        x: left ? -10 : W + 10,
        y: H + 10,
        vx: Math.cos(ang) * sp,
        vy: Math.sin(ang) * sp,
        w: 6 + Math.random() * 6,
        h: 9 + Math.random() * 8,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.3,
        flip: Math.random() * Math.PI,
        vf: 0.08 + Math.random() * 0.12,
        color: colors[i % colors.length],
        round: Math.random() < 0.25,
        // 分兩波噴出
        delay: i < count * 0.6 ? Math.random() * 8 : 18 + Math.random() * 10,
      });
    }
    const DURATION = 210; // 幀（約 3.5 秒）
    let frame = 0;
    let raf = 0;
    const tick = () => {
      frame++;
      ctx.clearRect(0, 0, W, H);
      for (const p of parts) {
        if (frame < p.delay) continue;
        p.vy += 0.38; // 重力
        p.vx *= 0.985; // 空氣阻力
        p.vy *= 0.985;
        p.x += p.vx + Math.sin((frame + p.delay) * 0.07) * 0.6; // 左右飄
        p.y += p.vy;
        p.rot += p.vr;
        p.flip += p.vf;
        const life = 1 - Math.max(0, (frame - DURATION + 50) / 50);
        if (life <= 0) continue;
        ctx.save();
        ctx.globalAlpha = life;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.scale(1, Math.cos(p.flip)); // 翻面
        ctx.fillStyle = p.color;
        if (p.round) {
          ctx.beginPath();
          ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        }
        ctx.restore();
      }
      if (frame < DURATION) raf = requestAnimationFrame(tick);
      else ctx.clearRect(0, 0, W, H);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", fit);
    };
  }, [count]);
  return <canvas ref={ref} className="confetti" aria-hidden="true" />;
}
