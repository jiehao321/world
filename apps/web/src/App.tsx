import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flame } from 'lucide-react';
import {
  type CityPulseSnapshot,
  type OwnerAgentDetail,
  type PublicAgentSummary,
} from '@world/shared';
import { BuildingInteriorModal } from './components/BuildingInteriorModal.js';
import { ChroniclePanel } from './components/ChroniclePanel.js';
import { CitizenDock } from './components/CitizenDock.js';
import { CityPulsePanel } from './components/CityPulsePanel.js';
import { CreateAgentModal } from './components/CreateAgentModal.js';
import { ExternalConnectModal } from './components/ExternalConnectModal.js';
import { InspectorDrawer } from './components/InspectorDrawer.js';
import { LiveFeedOverlay } from './components/LiveFeedOverlay.js';
import { MarketPanel } from './components/MarketPanel.js';
import { Minimap } from './components/Minimap.js';
import { TacticalHudOverlay } from './components/TacticalHudOverlay.js';
import { TopBar } from './components/TopBar.js';
import { VisitorChatBar, type VisitorChatEntry } from './components/VisitorChatBar.js';
import {
  WorldScene,
  type CameraMode,
  type CameraTelemetry,
  type VisitorTelemetry,
} from './engine/WorldScene.js';
import {
  getCityPulse,
  getWorldOverview,
  sendVisitorChat,
  type CreateAgentResponse,
} from './lib/api.js';
import { ObserverWsClient, type WsConnectionStatus } from './lib/wsClient.js';
import {
  loadVisitorContacts,
  upsertVisitorContact,
  type VisitorContactRecord,
} from './store/observerExtras.js';
import { loadOwnerSecrets, removeOwnerSecret, saveOwnerSecret } from './store/ownerSecrets.js';
import {
  createInitialWorldState,
  type SelectedEntity,
  type WorldState,
} from './store/worldStore.js';

type ActiveModal = 'none' | 'create' | 'external' | 'markets' | 'chronicles' | 'pulse';

const INITIAL_TELEMETRY: CameraTelemetry = {
  mode: 'fps',
  isFlying: false,
  pointerLocked: false,
  yawDeg: 0,
  altitude: 108,
  lookAt: null,
};

const INITIAL_VISITOR: VisitorTelemetry = {
  active: false,
  x: 0,
  z: 5,
  gx: 31.5,
  gz: 34.4,
  districtName: '中央环岛',
  nearestAgentId: null,
  nearestAgentName: null,
  nearestDistance: null,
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
  const [visitorTelemetry, setVisitorTelemetry] = useState<VisitorTelemetry>(INITIAL_VISITOR);
  const [visitorMode, setVisitorMode] = useState(false);
  const [visitorName, setVisitorName] = useState('星城访客');
  const [visitorBusy, setVisitorBusy] = useState(false);
  const [visitorLogs, setVisitorLogs] = useState<VisitorChatEntry[]>([]);
  const [visitorContacts, setVisitorContacts] = useState<VisitorContactRecord[]>(() =>
    loadVisitorContacts(),
  );
  const [cityPulse, setCityPulse] = useState<CityPulseSnapshot | null>(null);

  const [selectedEntity, setSelectedEntity] = useState<SelectedEntity | null>(null);
  const [activeInterior, setActiveInterior] = useState<{
    buildingId: string;
    linkedStructureId: string | null;
  } | null>(null);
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

  // Poll live city headline event & mayor pulse periodically (lightweight public endpoint)
  useEffect(() => {
    let cancelled = false;
    const fetchPulse = (): void => {
      void getCityPulse()
        .then((res) => {
          if (!cancelled) setCityPulse(res.pulse);
        })
        .catch(() => {
          // Silent retry on next cycle
        });
    };
    fetchPulse();
    const timer = window.setInterval(fetchPulse, 20000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Mount independent 2.5D Modern Pixel Metropolis WorldScene + ObserverWsClient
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
      onEnterBuilding: (buildingId, linkedStructureId) => {
        setSelectedEntity(null);
        setActiveInterior({ buildingId, linkedStructureId });
      },
      onFollowStopped: () => {
        setFollowAgentId(null);
      },
      onCameraTelemetry: (next) => {
        setTelemetry(next);
      },
      onVisitorTelemetry: (next) => {
        setVisitorTelemetry(next);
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

  // Sync selection, follow target, visitor mode, and owned badge highlight into WorldScene imperatively
  useEffect(() => {
    sceneRef.current?.setSelectedEntity(selectedEntity);
  }, [selectedEntity]);

  useEffect(() => {
    sceneRef.current?.setFollowAgent(followAgentId);
  }, [followAgentId]);

  useEffect(() => {
    sceneRef.current?.setOwnedAgentIds(ownedAgentIds);
  }, [ownedAgentIds]);

  useEffect(() => {
    sceneRef.current?.setVisitorName(visitorName);
  }, [visitorName]);

  const handleToggleVisitorMode = useCallback(() => {
    setVisitorMode((prev) => {
      const next = !prev;
      if (next) {
        setFollowAgentId(null);
        setSelectedEntity(null);
        sceneRef.current?.setVisitorMode(true, visitorName, 6);
        showToast('已化身像素访客踏入星城！WASD 或点击路面漫步，走近居民即可搭讪聊天');
      } else {
        sceneRef.current?.setVisitorMode(false);
        showToast('已退出访客漫游，恢复自由观察视角');
      }
      return next;
    });
  }, [visitorName, showToast]);

  const handleSendVisitorChat = useCallback(
    async (message: string, targetAgentId?: string) => {
      const cleanName = visitorName.trim() || '星城访客';
      sceneRef.current?.setVisitorSpeech(message, 5.5);
      setVisitorLogs((prev) => [
        ...prev.slice(-10),
        { id: `self_${Date.now()}`, speaker: cleanName, isSelf: true, text: message },
      ]);
      setVisitorBusy(true);
      try {
        const res = await sendVisitorChat({
          visitorName: cleanName,
          x: visitorTelemetry.x,
          z: visitorTelemetry.z,
          message,
          ...(targetAgentId ? { targetAgentId } : {}),
        });
        sceneRef.current?.pushTemporaryAgentSpeech(res.targetAgentId, res.reply, 7.5);
        setVisitorContacts((prev) => upsertVisitorContact(prev, res));
        setVisitorLogs((prev) => [
          ...prev.slice(-10),
          {
            id: `ai_${Date.now()}`,
            speaker: res.targetAgentName,
            archetype: res.targetArchetype,
            isSelf: false,
            text: res.reply,
            ...(res.gossipHint ? { gossipHint: res.gossipHint } : {}),
          },
        ]);
      } catch (err: unknown) {
        showToast(err instanceof Error ? err.message : '附近没有居民听到你的声音，再走近一点试试');
      } finally {
        setVisitorBusy(false);
      }
    },
    [visitorName, visitorTelemetry.x, visitorTelemetry.z, showToast],
  );

  const handleWalkVisitorToAgent = useCallback(
    (agentId: string) => {
      const target = worldState.agents.get(agentId);
      if (!target) {
        showToast('该居民暂时不在视野范围内');
        return;
      }
      setSelectedEntity({ kind: 'agent', id: target.id });
      sceneRef.current?.walkVisitorNearWorld(target.x, target.z);
      showToast(`正在走去「${target.name}」身边…`);
    },
    [worldState.agents, showToast],
  );

  const handleSpectateAgent = useCallback((agent: PublicAgentSummary) => {
    setVisitorMode(false);
    sceneRef.current?.setVisitorMode(false);
    setSelectedEntity({ kind: 'agent', id: agent.id });
    setFollowAgentId(agent.id);
    sceneRef.current?.setCameraMode('spectate_tps', agent.id);
  }, []);

  const handleSelectAgentById = useCallback(
    (agentId: string) => {
      const target = worldState.agents.get(agentId);
      if (target) {
        handleSpectateAgent(target);
      }
    },
    [worldState.agents, handleSpectateAgent],
  );

  // [1-8] and [ / ] quick-switch between autonomous AI citizens!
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

  const handleFlyTo = useCallback(
    (x: number, z: number) => {
      if (visitorMode) {
        sceneRef.current?.walkVisitorNearWorld(x, z);
        return;
      }
      setFollowAgentId(null);
      sceneRef.current?.flyTo(x, z);
    },
    [visitorMode],
  );

  const handleResetCamera = useCallback(() => {
    setVisitorMode(false);
    sceneRef.current?.setVisitorMode(false);
    setFollowAgentId(null);
    sceneRef.current?.resetCamera();
  }, []);

  const handleSetCameraMode = useCallback(
    (mode: CameraMode) => {
      if (mode === 'fps' || mode === 'overview') {
        if (visitorMode) {
          setVisitorMode(false);
          sceneRef.current?.setVisitorMode(false);
        }
        setFollowAgentId(null);
        sceneRef.current?.setCameraMode(mode, null);
      } else if (followAgentId) {
        sceneRef.current?.setCameraMode(mode, followAgentId);
      }
    },
    [followAgentId, visitorMode],
  );

  const handleToggleFlight = useCallback(() => {
    if (visitorMode) {
      setVisitorMode(false);
      sceneRef.current?.setVisitorMode(false);
    }
    setFollowAgentId(null);
    sceneRef.current?.toggleFlight();
  }, [visitorMode]);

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
    setVisitorMode(false);
    sceneRef.current?.setVisitorMode(false);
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

  const lockedChatAgent =
    visitorMode && selectedEntity?.kind === 'agent'
      ? (worldState.agents.get(selectedEntity.id) ?? null)
      : null;

  return (
    <div className="world-app">
      <div ref={canvasHostRef} className="world-canvas-container" />

      {webglFallback && (
        <div className="webgl-fallback-banner" role="alert">
          <h3>当前环境无法启用画布渲染</h3>
          <p>已安全切换至观察者面板模式（原因：{webglFallback}）。</p>
        </div>
      )}

      <TopBar
        worldState={worldState}
        wsStatus={wsStatus}
        ownedAgentIds={ownedAgentIds}
        visitorMode={visitorMode}
        onToggleVisitorMode={handleToggleVisitorMode}
        onOpenCityPulse={() => setActiveModal('pulse')}
        onResetCamera={handleResetCamera}
        onSelectAgent={handleSpectateAgent}
        onOpenCreateAgent={() => setActiveModal('create')}
        onOpenExternalConnect={() => setActiveModal('external')}
        onOpenMarkets={() => setActiveModal('markets')}
        onOpenChronicles={() => setActiveModal('chronicles')}
      />

      {/* Slim Top-Left Clickable City Headline Ticker */}
      {cityPulse && !visitorMode && (
        <button
          type="button"
          className={`city-headline-ticker ${cityPulse.headlineEvent.kind === 'alert' ? 'alert' : ''}`}
          onClick={() => setActiveModal('pulse')}
          title="点击查看星城今日头条、现任市长与实时风云榜"
        >
          <Flame
            size={12}
            color={cityPulse.headlineEvent.kind === 'alert' ? '#fca5a5' : '#fbbf24'}
          />
          <span className="ticker-tag">头条</span>
          <span className="ticker-title">{cityPulse.headlineEvent.title}</span>
          {cityPulse.mayor && <span className="ticker-mayor">· 市长：{cityPulse.mayor.name}</span>}
        </button>
      )}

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
        visitor={visitorTelemetry}
        viewportBounds={telemetry.viewportBounds}
        onFlyTo={handleFlyTo}
      />

      {visitorMode ? (
        <VisitorChatBar
          visitor={visitorTelemetry}
          visitorName={visitorName}
          onChangeVisitorName={setVisitorName}
          lockedTargetName={lockedChatAgent?.name ?? null}
          lockedTargetId={lockedChatAgent?.id ?? null}
          busy={visitorBusy}
          recentLogs={visitorLogs}
          contacts={visitorContacts}
          onWalkToAgent={handleWalkVisitorToAgent}
          onSendChat={(msg, targetId) => {
            void handleSendVisitorChat(msg, targetId);
          }}
          onExitVisitor={handleToggleVisitorMode}
        />
      ) : (
        <CitizenDock
          worldState={worldState}
          selectedEntity={selectedEntity}
          followAgentId={followAgentId}
          ownedAgentIds={ownedAgentIds}
          onSelectAgent={handleSpectateAgent}
        />
      )}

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
        onEnterBuilding={(bId, structId) => {
          setActiveInterior({ buildingId: bId, linkedStructureId: structId ?? null });
        }}
        onToast={showToast}
      />

      {activeModal === 'pulse' && (
        <CityPulsePanel
          initialPulse={cityPulse}
          onClose={() => setActiveModal('none')}
          onFlyTo={handleFlyTo}
          onSelectAgentById={handleSelectAgentById}
        />
      )}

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

      {activeInterior && (
        <BuildingInteriorModal
          buildingId={activeInterior.buildingId}
          linkedStructureId={activeInterior.linkedStructureId}
          worldState={worldState}
          cityPulse={cityPulse}
          visitorMode={visitorMode}
          visitorName={visitorName}
          onClose={() => setActiveInterior(null)}
          onSelectAgent={handleSpectateAgent}
          onSwitchBuilding={(nextBuildingId, nextStructId) => {
            setActiveInterior({
              buildingId: nextBuildingId,
              linkedStructureId: nextStructId ?? null,
            });
          }}
          onInspectStructure={(structureId) => {
            setSelectedEntity({ kind: 'structure', id: structureId });
          }}
          onOpenMarkets={() => {
            setActiveInterior(null);
            setActiveModal('markets');
          }}
          onOpenPulse={() => {
            setActiveInterior(null);
            setActiveModal('pulse');
          }}
          onOpenChronicles={() => {
            setActiveInterior(null);
            setActiveModal('chronicles');
          }}
          onMetroTravel={(gx, gz, stationName) => {
            setActiveInterior(null);
            sceneRef.current?.teleportToStationTile(gx, gz);
            showToast(`🚇 已搭乘星城环线地铁抵达「${stationName}」！`);
          }}
          onIndoorChat={async (agent, message, bId, bName) => {
            const cleanName = visitorName.trim() || '星城访客';
            try {
              const res = await sendVisitorChat({
                visitorName: cleanName,
                x: agent.x,
                z: agent.z,
                message,
                targetAgentId: agent.id,
                buildingId: bId,
                buildingName: bName,
              });
              sceneRef.current?.pushTemporaryAgentSpeech(res.targetAgentId, res.reply, 7.5);
              setVisitorContacts((prev) => upsertVisitorContact(prev, res));
              setVisitorLogs((prev) => [
                ...prev.slice(-10),
                { id: `self_${Date.now()}`, speaker: cleanName, isSelf: true, text: message },
                {
                  id: `ai_${Date.now() + 1}`,
                  speaker: res.targetAgentName,
                  archetype: res.targetArchetype,
                  isSelf: false,
                  text: res.reply,
                  ...(res.gossipHint ? { gossipHint: res.gossipHint } : {}),
                },
              ]);
              return {
                reply: res.reply,
                ...(res.gossipHint ? { gossipHint: res.gossipHint } : {}),
              };
            } catch (err: unknown) {
              showToast(err instanceof Error ? err.message : '与居民对话失败，请稍后重试');
              return null;
            }
          }}
          onToast={showToast}
        />
      )}

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}
