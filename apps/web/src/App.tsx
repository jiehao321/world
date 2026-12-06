import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type OwnerAgentDetail, type PublicAgentSummary } from '@world/shared';
import { ChroniclePanel } from './components/ChroniclePanel.js';
import { CitizenDock } from './components/CitizenDock.js';
import { CreateAgentModal } from './components/CreateAgentModal.js';
import { ExternalConnectModal } from './components/ExternalConnectModal.js';
import { InspectorDrawer } from './components/InspectorDrawer.js';
import { LiveFeedOverlay } from './components/LiveFeedOverlay.js';
import { MarketPanel } from './components/MarketPanel.js';
import { Minimap } from './components/Minimap.js';
import { TacticalHudOverlay } from './components/TacticalHudOverlay.js';
import { TopBar } from './components/TopBar.js';
import { WorldScene, type CameraMode, type CameraTelemetry } from './engine/WorldScene.js';
import { getWorldOverview, type CreateAgentResponse } from './lib/api.js';
import { ObserverWsClient, type WsConnectionStatus } from './lib/wsClient.js';
import { loadOwnerSecrets, removeOwnerSecret, saveOwnerSecret } from './store/ownerSecrets.js';
import {
  createInitialWorldState,
  type SelectedEntity,
  type WorldState,
} from './store/worldStore.js';

type ActiveModal = 'none' | 'create' | 'external' | 'markets' | 'chronicles';

const INITIAL_TELEMETRY: CameraTelemetry = {
  mode: 'fps',
  isFlying: false,
  pointerLocked: false,
  yawDeg: 0,
  altitude: 2,
  lookAt: null,
};

export function App() {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<WorldScene | null>(null);
  const wsClientRef = useRef<ObserverWsClient | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [worldState, setWorldState] = useState<WorldState>(() => createInitialWorldState());
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('connecting');
  const [webglFallback, setWebglFallback] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<CameraTelemetry>(INITIAL_TELEMETRY);

  const [selectedEntity, setSelectedEntity] = useState<SelectedEntity | null>(null);
  const [followAgentId, setFollowAgentId] = useState<string | null>(null);
  const [activeModal, setActiveModal] = useState<ActiveModal>('none');
  const [prefillExternalToken, setPrefillExternalToken] = useState('');
  const [ownerSecrets, setOwnerSecrets] = useState<Record<string, string>>(() =>
    loadOwnerSecrets(),
  );
  const [toast, setToast] = useState<string | null>(null);

  const ownedAgentIds = useMemo(() => new Set(Object.keys(ownerSecrets)), [ownerSecrets]);

  const orderedQuickAgents = useMemo(() => {
    const activeSpeakers = new Set(worldState.speeches.map((s) => s.agentId));
    return Array.from(worldState.agents.values())
      .sort((a, b) => {
        const aOwned = ownedAgentIds.has(a.id) ? 1 : 0;
        const bOwned = ownedAgentIds.has(b.id) ? 1 : 0;
        if (aOwned !== bOwned) return bOwned - aOwned;
        const aSpeak = activeSpeakers.has(a.id) ? 1 : 0;
        const bSpeak = activeSpeakers.has(b.id) ? 1 : 0;
        if (aSpeak !== bSpeak) return bSpeak - aSpeak;
        return a.name.localeCompare(b.name, 'zh-CN');
      })
      .slice(0, 8);
  }, [worldState.agents, worldState.speeches, ownedAgentIds]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3400);
  }, []);

  // Mount independent Three.js Xianxia WorldScene + ObserverWsClient
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;

    const scene = new WorldScene(host, {
      onSelectEntity: (entity) => {
        setSelectedEntity(entity);
        setFollowAgentId((prev) =>
          entity && entity.kind === 'agent' && prev === entity.id ? prev : null,
        );
      },
      onFollowStopped: () => {
        setFollowAgentId(null);
      },
      onCameraTelemetry: (next) => {
        setTelemetry(next);
      },
      onWebglFallback: (reason) => {
        setWebglFallback(reason);
      },
    });
    sceneRef.current = scene;

    const initialSecrets = loadOwnerSecrets();
    scene.setOwnedAgentIds(Object.keys(initialSecrets));

    const wsClient = new ObserverWsClient({
      onEngineInit: (payload, nextState) => {
        scene.applyWorldInit(payload, nextState);
      },
      onEngineTick: (payload, nextState) => {
        scene.applyWorldTick(payload, nextState);
      },
      onHudState: (nextState) => {
        setWorldState(nextState);
      },
      onStatusChange: (status) => {
        setWsStatus(status);
      },
      onOwnerError: (_code, message) => {
        console.warn('[ObserverWS] owner_error:', message);
      },
    });

    for (const [agentId, secret] of Object.entries(initialSecrets)) {
      wsClient.subscribeOwner(agentId, secret);
    }

    wsClientRef.current = wsClient;
    wsClient.start();

    let cancelled = false;
    void getWorldOverview()
      .then((overview) => {
        if (cancelled || wsClient.getState().initialized) return;
        const initPayload = { ...overview, type: 'world_init' as const };
        wsClient.ingestWorldInit(initPayload);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          console.warn('[App] Overview REST bootstrap deferred to WS:', err);
        }
      });

    return () => {
      cancelled = true;
      wsClient.dispose();
      wsClientRef.current = null;
      scene.dispose();
      sceneRef.current = null;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  // Sync selection, follow target, and owned badge highlight into WorldScene imperatively
  useEffect(() => {
    sceneRef.current?.setSelectedEntity(selectedEntity);
  }, [selectedEntity]);

  useEffect(() => {
    sceneRef.current?.setFollowAgent(followAgentId);
  }, [followAgentId]);

  useEffect(() => {
    sceneRef.current?.setOwnedAgentIds(ownedAgentIds);
  }, [ownedAgentIds]);

  const handleSpectateAgent = useCallback((agent: PublicAgentSummary) => {
    setSelectedEntity({ kind: 'agent', id: agent.id });
    setFollowAgentId(agent.id);
    sceneRef.current?.setCameraMode('spectate_tps', agent.id);
  }, []);

  // PUBG-style [1-8] and [ / ] quick-switch between autonomous AI cultivators!
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')
      ) {
        return;
      }
      if (activeModal !== 'none') return;

      if (e.key >= '1' && e.key <= '8') {
        const target = orderedQuickAgents[Number(e.key) - 1];
        if (target) {
          handleSpectateAgent(target);
        }
      } else if (e.key === '[' || e.key === ']') {
        if (orderedQuickAgents.length === 0) return;
        const curIdx = orderedQuickAgents.findIndex((a) => a.id === followAgentId);
        const step = e.key === ']' ? 1 : -1;
        const nextIdx =
          curIdx < 0 ? 0 : (curIdx + step + orderedQuickAgents.length) % orderedQuickAgents.length;
        const nextAgent = orderedQuickAgents[nextIdx];
        if (nextAgent) {
          handleSpectateAgent(nextAgent);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeModal, followAgentId, orderedQuickAgents, handleSpectateAgent]);

  const handleFlyTo = useCallback((x: number, z: number) => {
    setFollowAgentId(null);
    sceneRef.current?.flyTo(x, z);
  }, []);

  const handleResetCamera = useCallback(() => {
    setFollowAgentId(null);
    sceneRef.current?.resetCamera();
  }, []);

  const handleSetCameraMode = useCallback(
    (mode: CameraMode) => {
      if (mode === 'fps' || mode === 'overview') {
        setFollowAgentId(null);
        sceneRef.current?.setCameraMode(mode, null);
      } else if (followAgentId) {
        sceneRef.current?.setCameraMode(mode, followAgentId);
      }
    },
    [followAgentId],
  );

  const handleToggleFlight = useCallback(() => {
    setFollowAgentId(null);
    sceneRef.current?.toggleFlight();
  }, []);

  const handleRequestPointerLock = useCallback(() => {
    sceneRef.current?.requestPointerLock();
  }, []);

  const handleToggleFollowSpecific = useCallback((agentId: string) => {
    setFollowAgentId((prev) => (prev === agentId ? null : agentId));
  }, []);

  const handleUnlockOwnerSecret = useCallback(
    (agentId: string, ownerSecret: string, detail: OwnerAgentDetail) => {
      const next = saveOwnerSecret(agentId, ownerSecret);
      setOwnerSecrets(next);
      wsClientRef.current?.subscribeOwner(agentId, ownerSecret);
      wsClientRef.current?.ingestOwnerDetail(detail);
    },
    [],
  );

  const handleOwnerDetailPolled = useCallback((detail: OwnerAgentDetail) => {
    wsClientRef.current?.ingestOwnerDetail(detail);
  }, []);

  const handleAgentCreated = useCallback(
    (result: CreateAgentResponse) => {
      const next = saveOwnerSecret(result.agent.id, result.ownerSecret);
      setOwnerSecrets(next);
      wsClientRef.current?.subscribeOwner(result.agent.id, result.ownerSecret);
      wsClientRef.current?.ingestOwnerDetail(result.agent);
      if (result.agentToken) {
        setPrefillExternalToken(result.agentToken);
      }
      showToast(`居民「${result.agent.name}」已入住像素星城！`);
    },
    [showToast],
  );

  const handleFlyToCreated = useCallback((result: CreateAgentResponse) => {
    setActiveModal('none');
    setSelectedEntity({ kind: 'agent', id: result.agent.id });
    setFollowAgentId(result.agent.id);
    sceneRef.current?.setCameraMode('spectate_tps', result.agent.id);
  }, []);

  const handleOpenExternalWithToken = useCallback((token: string) => {
    setPrefillExternalToken(token);
    setActiveModal('external');
  }, []);

  const handleAgentDeleted = useCallback((agentId: string) => {
    const next = removeOwnerSecret(agentId);
    setOwnerSecrets(next);
    wsClientRef.current?.unsubscribeOwner(agentId);
    setSelectedEntity((prev) => (prev?.kind === 'agent' && prev.id === agentId ? null : prev));
    setFollowAgentId((prev) => (prev === agentId ? null : prev));
  }, []);

  const followAgentName = followAgentId
    ? (worldState.agents.get(followAgentId)?.name ?? null)
    : null;

  return (
    <div className="world-app">
      {/* Full-bleed independent 3D WebGL Xianxia Open World */}
      <div ref={canvasHostRef} className="world-canvas-container" />

      {webglFallback && (
        <div className="webgl-fallback-banner" role="alert">
          <h3>当前环境无法启用 3D WebGL 渲染</h3>
          <p>
            已安全切换至观察者面板模式（原因：{webglFallback}
            ）。您仍可使用顶部栏查看修士名录、万宝楼行情、天道编年、降临新修与管理私密托梦。
          </p>
        </div>
      )}

      <TopBar
        worldState={worldState}
        wsStatus={wsStatus}
        ownedAgentIds={ownedAgentIds}
        onResetCamera={handleResetCamera}
        onSelectAgent={handleSpectateAgent}
        onOpenCreateAgent={() => setActiveModal('create')}
        onOpenExternalConnect={() => setActiveModal('external')}
        onOpenMarkets={() => setActiveModal('markets')}
        onOpenChronicles={() => setActiveModal('chronicles')}
      />

      <TacticalHudOverlay
        telemetry={telemetry}
        worldState={worldState}
        followAgentName={followAgentName}
        onSetCameraMode={handleSetCameraMode}
        onToggleFlight={handleToggleFlight}
        onRequestPointerLock={handleRequestPointerLock}
        onFlyTo={handleFlyTo}
      />

      <LiveFeedOverlay worldState={worldState} onFlyTo={handleFlyTo} />

      <Minimap
        worldState={worldState}
        selectedEntity={selectedEntity}
        ownedAgentIds={ownedAgentIds}
        onFlyTo={handleFlyTo}
      />

      <CitizenDock
        worldState={worldState}
        selectedEntity={selectedEntity}
        followAgentId={followAgentId}
        ownedAgentIds={ownedAgentIds}
        onSelectAgent={handleSpectateAgent}
      />

      <InspectorDrawer
        worldState={worldState}
        selectedEntity={selectedEntity}
        followAgentId={followAgentId}
        ownerSecrets={ownerSecrets}
        onClose={() => {
          setSelectedEntity(null);
          setFollowAgentId(null);
        }}
        onFlyTo={handleFlyTo}
        onToggleFollowAgent={handleToggleFollowSpecific}
        onUnlockOwnerSecret={handleUnlockOwnerSecret}
        onOwnerDetailPolled={handleOwnerDetailPolled}
        onAgentDeleted={handleAgentDeleted}
        onOpenMarkets={() => setActiveModal('markets')}
        onToast={showToast}
      />

      {activeModal === 'create' && (
        <CreateAgentModal
          onClose={() => setActiveModal('none')}
          onCreated={handleAgentCreated}
          onFlyToCreated={handleFlyToCreated}
          onOpenExternalWithToken={handleOpenExternalWithToken}
        />
      )}

      {activeModal === 'external' && (
        <ExternalConnectModal
          initialToken={prefillExternalToken}
          onClose={() => setActiveModal('none')}
        />
      )}

      {activeModal === 'markets' && (
        <MarketPanel
          worldState={worldState}
          onClose={() => setActiveModal('none')}
          onFlyTo={handleFlyTo}
        />
      )}

      {activeModal === 'chronicles' && (
        <ChroniclePanel
          worldState={worldState}
          onClose={() => setActiveModal('none')}
          onFlyTo={handleFlyTo}
        />
      )}

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}
