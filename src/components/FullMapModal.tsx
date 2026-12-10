import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { MinimapSnapshot, WorldColliders } from '../game/types';

interface FullMapModalProps {
  colliders: WorldColliders | null;
  snapshot: MinimapSnapshot;
  onClose: () => void;
}

export function FullMapModal({ colliders, snapshot, onClose }: FullMapModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !colliders) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = 560;
    if (canvas.width !== size * dpr) {
      canvas.width = size * dpr;
      canvas.height = size * dpr;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);

    ctx.fillStyle = '#12151b';
    ctx.fillRect(0, 0, size, size);

    const grid = colliders.spatialGrid;
    const minX = grid ? grid.minX : colliders.worldBounds.minX;
    const minZ = grid ? grid.minZ : colliders.worldBounds.minZ;
    const worldSpanX = grid
      ? grid.cols * grid.cellSize
      : colliders.worldBounds.maxX - colliders.worldBounds.minX;
    const worldSpanZ = grid
      ? grid.rows * grid.cellSize
      : colliders.worldBounds.maxZ - colliders.worldBounds.minZ;

    if (grid?.radarCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(grid.radarCanvas, 0, 0, size, size);
    } else {
      ctx.save();
      ctx.scale(size / worldSpanX, size / worldSpanZ);
      ctx.translate(-minX, -minZ);

      ctx.fillStyle = '#1d2229';
      for (const r of colliders.roads) {
        ctx.fillRect(r.minX, r.minZ, r.maxX - r.minX, r.maxZ - r.minZ);
      }
      for (const sw of colliders.sidewalks) {
        ctx.fillStyle = sw.kind === 'plaza' ? '#274b34' : '#313844';
        ctx.fillRect(sw.minX, sw.minZ, sw.maxX - sw.minX, sw.maxZ - sw.minZ);
      }
      for (const b of colliders.aabbs) {
        ctx.fillStyle = b.kind === 'building' ? b.color ?? '#586375' : '#636b78';
        ctx.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
      }
      ctx.restore();
    }

    // Subtle 3x3 tile grid lines (120m each on 360x360m map)
    ctx.strokeStyle = 'rgba(232, 198, 120, 0.14)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) {
      const pos = (size / 3) * i;
      ctx.beginPath();
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos, size);
      ctx.moveTo(0, pos);
      ctx.lineTo(size, pos);
      ctx.stroke();
    }

    const toCanvasX = (wx: number) => ((wx - minX) / worldSpanX) * size;
    const toCanvasY = (wz: number) => ((wz - minZ) / worldSpanZ) * size;

    // Subtle camera FOV cone behind player heading
    const px = toCanvasX(snapshot.playerX);
    const py = toCanvasY(snapshot.playerZ);
    const camFwdX = Math.sin(snapshot.cameraYaw);
    const camFwdZ = Math.cos(snapshot.cameraYaw);
    const camScreenAngle = Math.atan2(camFwdX, -camFwdZ);

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(camScreenAngle);
    const coneGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, 42);
    coneGrad.addColorStop(0, 'rgba(232, 198, 120, 0.28)');
    coneGrad.addColorStop(1, 'rgba(232, 198, 120, 0)');
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 42, -Math.PI / 2 - 0.42, -Math.PI / 2 + 0.42);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Mission markers (Home, Pending return visits, Scheduled visits)
    if (snapshot.missionMarkers && snapshot.missionMarkers.length > 0) {
      for (const marker of snapshot.missionMarkers) {
        const mx = toCanvasX(marker.x);
        const my = toCanvasY(marker.z);
        ctx.save();
        ctx.translate(mx, my);
        ctx.strokeStyle = '#0e1116';
        ctx.lineWidth = 1.8;
        if (marker.kind === 'home') {
          ctx.fillStyle = '#f59e0b';
          ctx.fillRect(-5.5, -5.5, 11, 11);
          ctx.strokeRect(-5.5, -5.5, 11, 11);
        } else if (marker.kind === 'chapel') {
          ctx.fillStyle = '#c084fc';
          ctx.beginPath();
          ctx.moveTo(0, -8);
          ctx.lineTo(7.5, 0);
          ctx.lineTo(0, 8);
          ctx.lineTo(-7.5, 0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#fde68a';
          ctx.fillRect(-1.5, -4, 3, 8);
          ctx.fillRect(-4, -1.5, 8, 3);
        } else {
          ctx.fillStyle =
            marker.kind === 'baptism_visit'
              ? '#fbbf24'
              : marker.kind === 'pending_visit'
                ? '#34d399'
                : marker.kind === 'scheduled_visit'
                  ? '#60a5fa'
                  : '#cbd5e1';
          ctx.beginPath();
          ctx.arc(0, 0, marker.kind === 'baptism_visit' ? 6.2 : 5.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Parked bicycle marker when dismounted
    if (
      !snapshot.isRidingBike &&
      snapshot.bikeX !== undefined &&
      snapshot.bikeZ !== undefined
    ) {
      const bx = toCanvasX(snapshot.bikeX);
      const by = toCanvasY(snapshot.bikeZ);
      ctx.save();
      ctx.translate(bx, by);
      ctx.fillStyle = '#e8c678';
      ctx.strokeStyle = '#0e1116';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(0, -6.5);
      ctx.lineTo(5.5, 0);
      ctx.lineTo(0, 6.5);
      ctx.lineTo(-5.5, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Companion marker (Élder Santos)
    const cx = toCanvasX(snapshot.companionX);
    const cy = toCanvasY(snapshot.companionZ);
    ctx.fillStyle = '#3b82f6';
    ctx.beginPath();
    ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Player marker (Élder Oliveira)
    const pFwdX = Math.sin(snapshot.playerYaw);
    const pFwdZ = Math.cos(snapshot.playerYaw);
    const pAngle = Math.atan2(pFwdX, -pFwdZ);

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(pAngle);
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#0e1116';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -9.5);
    ctx.lineTo(7, 7);
    ctx.lineTo(0, 3.5);
    ctx.lineTo(-7, 7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Cardinal direction labels
    ctx.fillStyle = 'rgba(244, 239, 228, 0.85)';
    ctx.font = 'bold 11px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', size / 2, 14);
    ctx.fillText('S', size / 2, size - 14);
    ctx.fillText('O', 14, size / 2);
    ctx.fillText('L', size - 14, size / 2);

    ctx.restore();
  }, [colliders, snapshot]);

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-[#0d1016]/86 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Mapa completo do bairro"
    >
      <div
        className="flex flex-col rounded-xl border border-[#e8c678]/35 bg-[#12161d] p-4 shadow-2xl max-w-[94vw] max-h-[94vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold tracking-wide text-[#f4efe4] leading-none">
              MAPA DO BAIRRO
            </h2>
            <p className="mt-1 text-xs text-[#b9b3a7]">
              360 × 360 m · 9 quadras conectadas
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1.5 rounded-md border border-white/15 bg-[#1a202b] hover:bg-[#232b39] px-3 py-1.5 text-xs font-medium text-[#f4efe4] transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5 text-[#e8c678]" />
            <span>Fechar (M)</span>
          </button>
        </div>

        <div className="relative overflow-hidden rounded-lg border border-white/12 bg-[#0f1318]">
          <canvas
            ref={canvasRef}
            className="block w-[min(70vh,82vw,560px)] h-[min(70vh,82vw,560px)]"
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#c8c2b6]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rotate-45 bg-[#f8fafc] border border-[#0e1116]" />
              <span>Élder Oliveira (Você)</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#3b82f6] border border-white" />
              <span>Élder Santos</span>
            </span>
            {snapshot.bikeX !== undefined && (
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-2.5 h-2.5 rotate-45 bg-[#e8c678] border border-[#0e1116]" />
                <span>Bicicleta</span>
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 bg-[#f59e0b] border border-[#0e1116]" />
              <span>Casa da Dupla</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rotate-45 bg-[#c084fc] border border-[#0e1116]" />
              <span>Capela</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#fbbf24] border border-[#0e1116]" />
              <span>Batismo</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#34d399] border border-[#0e1116]" />
              <span>Retorno Hoje</span>
            </span>
          </div>
          <span className="text-[11px] text-[#9b9589]">Pressione M ou Esc para voltar</span>
        </div>
      </div>
    </div>
  );
}
