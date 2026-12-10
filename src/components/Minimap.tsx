import { useEffect, useRef } from 'react';
import { MinimapSnapshot, WorldColliders } from '../game/types';

interface MinimapProps {
  colliders: WorldColliders | null;
  snapshot: MinimapSnapshot;
  size?: number;
}

export function Minimap({ colliders, snapshot, size = 168 }: MinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !colliders) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ratio = size / 168;
    if (canvas.width !== Math.round(size * dpr)) {
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const radius = size / 2 - Math.max(4, 6 * ratio);
    const scale = (colliders.spatialGrid ? 1.65 : 2.05) * ratio; // pixels per meter (~49m radar radius)

    // Clip to circular radar interior
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();

    // Base background
    ctx.fillStyle = '#12151b';
    ctx.fillRect(0, 0, size, size);

    // Transform world XZ -> radar XY centered at player, rotated so camera forward = UP
    const yaw = snapshot.cameraYaw;
    const rx = -Math.cos(yaw);
    const rz = Math.sin(yaw);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);

    // Matrix mapping world (x, z) -> canvas (u, v)
    ctx.save();
    ctx.translate(cx, cy);
    ctx.transform(
      rx * scale,
      -fx * scale,
      rz * scale,
      -fz * scale,
      -(rx * snapshot.playerX + rz * snapshot.playerZ) * scale,
      (fx * snapshot.playerX + fz * snapshot.playerZ) * scale
    );

    const grid = colliders.spatialGrid;
    if (grid?.radarCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        grid.radarCanvas,
        grid.minX,
        grid.minZ,
        grid.cols * grid.cellSize,
        grid.rows * grid.cellSize
      );
    } else {
      // Asphalt road surfaces
      ctx.fillStyle = '#1d2229';
      for (const r of colliders.roads) {
        ctx.fillRect(r.minX, r.minZ, r.maxX - r.minX, r.maxZ - r.minZ);
      }

      // Road lane markings
      if (colliders.roadMarkings && colliders.roadMarkings.length > 0) {
        ctx.fillStyle = 'rgba(241, 245, 249, 0.55)';
        for (const m of colliders.roadMarkings) {
          ctx.fillRect(m.minX, m.minZ, m.maxX - m.minX, m.maxZ - m.minZ);
        }
      }

      // Sidewalks & green lawn / plaza
      for (const sw of colliders.sidewalks) {
        ctx.fillStyle = sw.kind === 'plaza' ? '#274b34' : '#313844';
        ctx.fillRect(sw.minX, sw.minZ, sw.maxX - sw.minX, sw.maxZ - sw.minZ);
      }

      // Building, wall, and gate footprints
      for (const b of colliders.aabbs) {
        if (b.kind === 'building') {
          ctx.fillStyle = b.color ?? '#586375';
          ctx.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.65)';
          ctx.lineWidth = 0.35;
          ctx.strokeRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
        } else if (b.kind === 'wall') {
          ctx.fillStyle = '#636b78';
          ctx.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
        } else if (b.kind === 'prop') {
          ctx.fillStyle = '#94a3b8';
          ctx.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
        }
      }

      // Utility poles
      if (colliders.poles) {
        ctx.fillStyle = '#cbd5e1';
        for (const p of colliders.poles) {
          ctx.beginPath();
          ctx.arc(p.x, p.z, 0.38, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Tree canopies
      ctx.fillStyle = 'rgba(72, 148, 86, 0.78)';
      for (const t of colliders.trees) {
        ctx.beginPath();
        ctx.arc(t.x, t.z, t.radius || 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Orthogonal street-aligned GPS route polyline in world space
    if (snapshot.gpsRoute && snapshot.gpsRoute.length >= 2) {
      ctx.save();
      ctx.strokeStyle = snapshot.gpsIsBaptism ? '#fbbf24' : '#38bdf8';
      ctx.lineWidth = grid ? 1.55 : 1.25;
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      ctx.setLineDash([2.6, 2.0]);
      ctx.beginPath();
      ctx.moveTo(snapshot.gpsRoute[0].x, snapshot.gpsRoute[0].z);
      for (let i = 1; i < snapshot.gpsRoute.length; i++) {
        ctx.lineTo(snapshot.gpsRoute[i].x, snapshot.gpsRoute[i].z);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Mission house & return-visit markers in world space
    if (snapshot.missionMarkers && snapshot.missionMarkers.length > 0) {
      const mRadius = grid ? 1.95 : 1.55;
      for (const marker of snapshot.missionMarkers) {
        ctx.save();
        ctx.translate(marker.x, marker.z);
        ctx.strokeStyle = '#0e1116';
        ctx.lineWidth = grid ? 0.65 : 0.5;
        if (marker.kind === 'home') {
          ctx.fillStyle = '#f59e0b';
          ctx.fillRect(-mRadius, -mRadius, mRadius * 2, mRadius * 2);
          ctx.strokeRect(-mRadius, -mRadius, mRadius * 2, mRadius * 2);
        } else {
          ctx.fillStyle =
            marker.kind === 'pending_visit'
              ? '#34d399'
              : marker.kind === 'scheduled_visit'
                ? '#60a5fa'
                : '#cbd5e1';
          ctx.beginPath();
          ctx.arc(0, 0, mRadius, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Parked bicycle marker in world space when dismounted
    if (
      !snapshot.isRidingBike &&
      snapshot.bikeX !== undefined &&
      snapshot.bikeZ !== undefined
    ) {
      const bx = snapshot.bikeX;
      const bz = snapshot.bikeZ;
      const r = grid ? 1.85 : 1.45;
      ctx.save();
      ctx.translate(bx, bz);
      ctx.rotate(-(snapshot.bikeYaw ?? 0));
      ctx.fillStyle = '#e8c678';
      ctx.strokeStyle = '#0e1116';
      ctx.lineWidth = grid ? 0.65 : 0.5;
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.2);
      ctx.lineTo(r * 0.9, 0);
      ctx.lineTo(0, r * 1.2);
      ctx.lineTo(-r * 0.9, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Companion marker (Élder Santos) in world space
    ctx.fillStyle = '#3b82f6';
    ctx.beginPath();
    ctx.arc(snapshot.companionX, snapshot.companionZ, grid ? 1.7 : 1.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = grid ? 0.55 : 0.45;
    ctx.stroke();

    ctx.restore();

    // Subtle radar radial vignette
    const vig = ctx.createRadialGradient(cx, cy, radius * 0.58, cx, cy, radius);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(8,10,14,0.45)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, size, size);

    // Player directional chevron at center
    const pFwdX = Math.sin(snapshot.playerYaw);
    const pFwdZ = Math.cos(snapshot.playerYaw);
    const pScreenRight = pFwdX * rx + pFwdZ * rz;
    const pScreenUp = pFwdX * fx + pFwdZ * fz;
    const pAngle = Math.atan2(pScreenRight, pScreenUp);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(pAngle);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0e1116';
    ctx.lineWidth = Math.max(1.2, 1.6 * ratio);
    ctx.beginPath();
    ctx.moveTo(0, -7.5 * ratio);
    ctx.lineTo(5.6 * ratio, 5.5 * ratio);
    ctx.lineTo(0, 2.8 * ratio);
    ctx.lineTo(-5.6 * ratio, 5.5 * ratio);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.restore(); // end circular clip

    // Outer GTA-style radar bezel ring
    ctx.strokeStyle = '#11151b';
    ctx.lineWidth = Math.max(3, 5 * ratio);
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 1.5 * ratio, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(232, 198, 120, 0.55)';
    ctx.lineWidth = Math.max(1, 1.4 * ratio);
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 0.5 * ratio, 0, Math.PI * 2);
    ctx.stroke();

    // Off-radar compass edge directional pips for pending return visits & evening home
    if (snapshot.missionMarkers && snapshot.missionMarkers.length > 0) {
      const edgeLimit = radius - 3 * ratio;
      const pipSize = Math.max(4.5, 5.5 * ratio);
      const isEvening = (snapshot.dayClock?.nightFactor ?? 0) >= 0.35;

      for (let i = 0; i < snapshot.missionMarkers.length; i++) {
        const marker = snapshot.missionMarkers[i];
        const showEdge =
          marker.kind === 'pending_visit' || (marker.kind === 'home' && isEvening);
        if (!showEdge) continue;

        const dx = marker.x - snapshot.playerX;
        const dz = marker.z - snapshot.playerZ;
        const screenRightPx = (dx * rx + dz * rz) * scale;
        const screenUpPx = (dx * fx + dz * fz) * scale;
        const distPx = Math.hypot(screenRightPx, screenUpPx);
        if (distPx <= edgeLimit || distPx < 0.001) continue;

        const ux = screenRightPx / distPx;
        const uy = screenUpPx / distPx;
        const ex = cx + ux * (radius - 0.5 * ratio);
        const ey = cy - uy * (radius - 0.5 * ratio);
        const angle = Math.atan2(ux, uy);

        ctx.save();
        ctx.translate(ex, ey);
        ctx.rotate(angle);
        ctx.fillStyle = marker.kind === 'home' ? '#f59e0b' : '#34d399';
        ctx.strokeStyle = '#0e1116';
        ctx.lineWidth = Math.max(1, 1.25 * ratio);
        ctx.beginPath();
        ctx.moveTo(0, -pipSize * 1.15);
        ctx.lineTo(pipSize * 0.78, pipSize * 0.55);
        ctx.lineTo(0, pipSize * 0.2);
        ctx.lineTo(-pipSize * 0.78, pipSize * 0.55);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // Orbiting North ('N') compass indicator along rim (World North = (0, -1))
    const nScreenRight = -rz;
    const nScreenUp = -fz;
    const nx = cx + nScreenRight * (radius + 1 * ratio);
    const ny = cy - nScreenUp * (radius + 1 * ratio);
    const northR = Math.max(6.5, 8.5 * ratio);

    ctx.fillStyle = '#12161d';
    ctx.beginPath();
    ctx.arc(nx, ny, northR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#e8c678';
    ctx.lineWidth = Math.max(1, 1.2 * ratio);
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = `bold ${Math.max(7.5, 9.5 * ratio)}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 0.5);

    ctx.restore();
  }, [colliders, snapshot, size]);

  return (
    <div className="pointer-events-none select-none" aria-label="Minimapa">
      <canvas
        ref={canvasRef}
        style={{ width: `${size}px`, height: `${size}px` }}
        className="block rounded-full shadow-lg"
      />
    </div>
  );
}
