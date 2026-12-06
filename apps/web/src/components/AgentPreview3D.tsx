import { useEffect, useRef } from 'react';
import { RotateCw } from 'lucide-react';
import { GENESIS_BIND_DAYS, GENESIS_STIPEND_SILVER, type AgentAppearance } from '@world/shared';
import { PreviewStage } from '../engine/PreviewStage.js';

export interface AgentPreview3DProps {
  appearance: AgentAppearance;
  name: string;
}

export function AgentPreview3D({ appearance, name }: AgentPreview3DProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<PreviewStage | null>(null);
  const initialAppearanceRef = useRef(appearance);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const stage = new PreviewStage(host, initialAppearanceRef.current);
    stageRef.current = stage;
    return () => {
      stage.dispose();
      stageRef.current = null;
    };
  }, []);

  useEffect(() => {
    stageRef.current?.applyAppearance(appearance);
  }, [appearance]);

  return (
    <div className="preview-stage-card">
      <div className="preview-stage-viewport" ref={hostRef} aria-label="2.5D 像素角色外观预览" />
      <div className="preview-drag-hint">
        <RotateCw size={11} />
        左右拖拽切换四向像素朝向
      </div>
      <div className="preview-stage-caption">
        <div className="preview-stage-name">{name.trim() || '未命名公民'}</div>
        <div className="preview-stage-meta">
          初始携带 {GENESIS_STIPEND_SILVER} 创世银币（{GENESIS_BIND_DAYS} 日绑定）
        </div>
      </div>
    </div>
  );
}
