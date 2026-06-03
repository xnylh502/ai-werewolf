import { useEffect, useRef } from 'react';

interface Props {
  weather: 'sunny' | 'rainy';
}

interface Drop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  length: number;
  opacity: number;
}

interface Ripple {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  opacity: number;
}

export function WeatherLayer({ weather }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const safeCtx = ctx;

    let animationFrameId: number;
    let width = (canvas.width = canvas.offsetWidth);
    let height = (canvas.height = canvas.offsetHeight);

    const drops: Drop[] = [];
    const ripples: Ripple[] = [];
    const maxDrops = 100;

    function handleResize() {
      if (!canvas) return;
      width = canvas.width = canvas.offsetWidth;
      height = canvas.height = canvas.offsetHeight;
    }

    window.addEventListener('resize', handleResize);

    function createDrop(): Drop {
      return {
        x: Math.random() * width,
        y: Math.random() * -100,
        vx: -1.5 - Math.random() * 1.5,
        vy: 12 + Math.random() * 6,
        length: 15 + Math.random() * 15,
        opacity: 0.15 + Math.random() * 0.35,
      };
    }

    function createRipple(x: number, y: number): Ripple {
      return {
        x,
        y,
        radius: 1,
        maxRadius: 8 + Math.random() * 10,
        opacity: 0.6,
      };
    }

    function loop() {
      safeCtx.clearRect(0, 0, width, height);

      if (weather === 'rainy' && drops.length < maxDrops) {
        for (let i = 0; i < 2; i++) {
          drops.push(createDrop());
        }
      }

      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i];
        d.x += d.vx;
        d.y += d.vy;

        safeCtx.strokeStyle = `rgba(180, 220, 255, ${d.opacity})`;
        safeCtx.lineWidth = 1.2;
        safeCtx.beginPath();
        safeCtx.moveTo(d.x, d.y);
        safeCtx.lineTo(d.x + d.vx * 0.8, d.y + d.length);
        safeCtx.stroke();

        if (d.y > height - 10 || d.x < 0) {
          if (Math.random() > 0.4) {
            ripples.push(createRipple(d.x, height - 10 - Math.random() * 15));
          }
          if (weather === 'rainy') {
            drops[i] = createDrop();
          } else {
            drops.splice(i, 1);
          }
        }
      }

      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        r.radius += 0.45;
        r.opacity -= 0.015;

        if (r.opacity <= 0) {
          ripples.splice(i, 1);
          continue;
        }

        safeCtx.strokeStyle = `rgba(200, 230, 255, ${r.opacity})`;
        safeCtx.lineWidth = 0.8;
        safeCtx.beginPath();
        safeCtx.ellipse(r.x, r.y, r.radius, r.radius * 0.4, 0, 0, Math.PI * 2);
        safeCtx.stroke();
      }

      animationFrameId = requestAnimationFrame(loop);
    }

    loop();

    return () => {
      window.removeEventListener('resize', handleResize);
      cancelAnimationFrame(animationFrameId);
    };
  }, [weather]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 5,
      }}
    />
  );
}
