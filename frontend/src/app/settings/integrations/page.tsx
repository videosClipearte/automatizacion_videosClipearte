'use client';
// src/app/settings/integrations/page.tsx
import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import {
  CheckCircle, XCircle, Eye, EyeOff, Loader2, Zap, HardDrive,
  Send, Sparkles, FolderCheck, Bot, CheckCircle2, Database,
  Copy, Check, RefreshCw, Trash2, Clock, KeyRound, DownloadCloud,
  Coins, ExternalLink
} from 'lucide-react';
import { GlassCard } from '@/components/ui/GlassCard';
import { AutoResizeTextarea } from '@/components/ui/AutoResizeTextarea';
import { sendTelegramMessage } from '@/lib/services/telegramService';
import { generateWithGemini } from '@/lib/services/geminiService';
import {
  verifyDriveFolderAccess,
  getGoogleDriveToken,
  requestGoogleDriveOAuthToken
} from '@/lib/services/driveService';
import {
  getStoredSupabaseConfig, saveStoredSupabaseConfig,
  testSupabaseConnection, getSupabase
} from '@/lib/supabase';
import {
  loadAppConfig, saveAppConfig, clearConfigCache
} from '@/lib/services/appConfigService';
import { testClipearteConnection } from '@/lib/services/clipearteService';
import { generateExternalApiKey } from '@/lib/external/externalApiAuth';
import {
  DEFAULT_EXTERNAL_LOGS_STATE,
  loadExternalApiConfig,
  loadExternalApiLogs,
  saveExternalApiConfig,
  type ExternalApiLogsState,
} from '@/lib/external/externalApiState';

function YoutubeIcon({ size = 16, className = '' }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
    </svg>
  );
}

export default function IntegrationsPage() {
  // Telegram Bot state
  const [telegramToken, setTelegramToken] = useState('');
  const [telegramGroupId, setTelegramGroupId] = useState('');
  const [telegramAdminChatId, setTelegramAdminChatId] = useState('');
  const [telegramConnected, setTelegramConnected] = useState(true);
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [savingTelegram, setSavingTelegram] = useState(false);
  const [showTelegramToken, setShowTelegramToken] = useState(false);
  const [telegramFeedback, setTelegramFeedback] = useState<{ success: boolean; msg: string } | null>(null);
  const [activatingWebhook, setActivatingWebhook] = useState(false);
  const [webhookFeedback, setWebhookFeedback] = useState<{ success: boolean; msg: string } | null>(null);

  // Gemini AI state
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [geminiModel, setGeminiModel] = useState('gemini-3.8-flash');
  const [geminiPrompt, setGeminiPrompt] = useState('');
  const [geminiTemperature, setGeminiTemperature] = useState(0.7);
  const [geminiConnected, setGeminiConnected] = useState(true);
  const [testingGemini, setTestingGemini] = useState(false);
  const [savingGemini, setSavingGemini] = useState(false);
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [geminiFeedback, setGeminiFeedback] = useState<{ success: boolean; msg: string } | null>(null);

  // Google Drive state
  const [driveClientId, setDriveClientId] = useState('');
  const [driveClientSecret, setDriveClientSecret] = useState('');
  const [driveFolderId, setDriveFolderId] = useState('');
  const [driveAutoDownload, setDriveAutoDownload] = useState(true);
  const [driveAutoDelete, setDriveAutoDelete] = useState(true);
  const [driveRetentionHours, setDriveRetentionHours] = useState(120);
  const [driveConnected, setDriveConnected] = useState(true);
  const [testingDrive, setTestingDrive] = useState(false);
  const [savingDrive, setSavingDrive] = useState(false);
  const [showDriveSecret, setShowDriveSecret] = useState(false);
  const [connectingDriveOAuth, setConnectingDriveOAuth] = useState(false);
  const [driveOAuthToken, setDriveOAuthToken] = useState<string | null>(null);
  const [driveFeedback, setDriveFeedback] = useState<{ success: boolean; msg: string } | null>(null);

  // YouTube Data API v3 state
  const [youtubeClientId, setYoutubeClientId] = useState('');
  const [youtubeClientSecret, setYoutubeClientSecret] = useState('');
  const [showYoutubeSecret, setShowYoutubeSecret] = useState(false);
  const [savingYoutube, setSavingYoutube] = useState(false);
  const [youtubeFeedback, setYoutubeFeedback] = useState<{ success: boolean; msg: string } | null>(null);

  // Clipearte Auto-Monetización state (apagado por defecto)
  const [clipearteActivo, setClipearteActivo] = useState(false);
  const [clipearteActivadoDesde, setClipearteActivadoDesde] = useState('');
  const [clipearteEmail, setClipearteEmail] = useState('');
  const [clipeartePassword, setClipeartePassword] = useState('');
  const [showClipeartePassword, setShowClipeartePassword] = useState(false);
  const [clipearteVistasYoutube, setClipearteVistasYoutube] = useState(1000);
  const [clipearteVistasOtras, setClipearteVistasOtras] = useState(700);
  const [clipearteHorasLimite, setClipearteHorasLimite] = useState(48);
  const [clipearteExcludedIds, setClipearteExcludedIds] = useState<string[]>([]);
  const [savingClipearte, setSavingClipearte] = useState(false);
  const [testingClipearte, setTestingClipearte] = useState(false);
  const [clipearteFeedback, setClipearteFeedback] = useState<{ success: boolean; msg: string } | null>(null);

  // Monid Free Social API & Growth Guardrails state
  const [monidApiKey, setMonidApiKey] = useState('');
  const [showMonidKey, setShowMonidKey] = useState(false);
  const [monidDryRun, setMonidDryRun] = useState(false);
  const [monidMaxPaidSpendUsd, setMonidMaxPaidSpendUsd] = useState(0.15);
  const [monidPaidFallback, setMonidPaidFallback] = useState(false);
  const [monidAnomalyWindow, setMonidAnomalyWindow] = useState(10);
  const [monidAnomalyThreshold, setMonidAnomalyThreshold] = useState(40);
  const [savingMonid, setSavingMonid] = useState(false);
  const [monidFeedback, setMonidFeedback] = useState<{ success: boolean; msg: string } | null>(null);

  // API Externa de Publicación Automática (REST / Bot Local)
  const [extEnabled, setExtEnabled] = useState(true);
  const [extApiKey, setExtApiKey] = useState('');
  const [showExtApiKey, setShowExtApiKey] = useState(false);
  const [copiedExtApiKey, setCopiedExtApiKey] = useState(false);
  const [extMaxRetries, setExtMaxRetries] = useState(3);
  const [extClaimTtl, setExtClaimTtl] = useState(15);
  const [extSilenceTelegram, setExtSilenceTelegram] = useState(false);
  const [extGraceMinutes, setExtGraceMinutes] = useState(20);
  const [extManagedPlatforms, setExtManagedPlatforms] = useState<string[]>(['tiktok', 'instagram', 'facebook']);
  const [extDefaultLocalFolder, setExtDefaultLocalFolder] = useState('');
  const [extLogs, setExtLogs] = useState<ExternalApiLogsState>(DEFAULT_EXTERNAL_LOGS_STATE);
  const [savingExtApi, setSavingExtApi] = useState(false);
  const [testingExtApi, setTestingExtApi] = useState(false);
  const [extApiFeedback, setExtApiFeedback] = useState<{ success: boolean; msg: string } | null>(null);

  // Supabase state
  const [supabaseUrl, setSupabaseUrl] = useState('');
  const [supabaseKey, setSupabaseKey] = useState('');
  const [supabaseConnected, setSupabaseConnected] = useState(false);
  const [testingSupabase, setTestingSupabase] = useState(false);
  const [savingSupabase, setSavingSupabase] = useState(false);
  const [showSupabaseKey, setShowSupabaseKey] = useState(false);
  const [supabaseFeedback, setSupabaseFeedback] = useState<{ success: boolean; msg: string } | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [currentOrigin, setCurrentOrigin] = useState('');
  const [syncingFromSupabase, setSyncingFromSupabase] = useState(false);

  // Global notification
  const [globalSaved, setGlobalSaved] = useState(false);

  // Cargar configs desde Supabase al montar
  useEffect(() => {
    // Supabase URL/Key viene de localStorage (se necesita para conectar)
    const supa = getStoredSupabaseConfig();
    setSupabaseUrl(supa.url);
    setSupabaseKey(supa.anonKey);
    if (supa.url && !supa.url.includes('xyzcompany') && !supa.url.includes('fallback')) {
      setSupabaseConnected(true);
    }

    // Resto de claves API vienen de Supabase
    loadAppConfig().then((cfg) => {
      setTelegramToken(cfg.telegram_bot_token);
      setTelegramGroupId(cfg.telegram_group_id);
      setTelegramAdminChatId(cfg.telegram_admin_chat_id);

      setGeminiApiKey(cfg.gemini_api_key);
      // Migrar modelos retirados al sucesor oficial
      const retiredMap: Record<string, string> = {
        'gemini-1.5-flash': 'gemini-flash-lite-latest',
        'gemini-1.5-flash-latest': 'gemini-flash-lite-latest',
        'gemini-1.5-pro': 'gemini-flash-lite-latest',
        'gemini-3.8-flash': 'gemini-flash-lite-latest',
        'gemini-3.5-flash': 'gemini-flash-lite-latest',
        'gemini-3.5-flash-lite': 'gemini-flash-lite-latest',
      };
      const rawModel = cfg.gemini_model || 'gemini-flash-lite-latest';
      setGeminiModel(retiredMap[rawModel] || rawModel);
      setGeminiPrompt(cfg.gemini_system_prompt);
      setGeminiTemperature(cfg.gemini_temperature);

      setDriveClientId(cfg.drive_client_id);
      setDriveClientSecret(cfg.drive_client_secret);
      setDriveFolderId(cfg.drive_folder_id);
      setDriveAutoDownload(cfg.drive_auto_download);
      setDriveAutoDelete(cfg.drive_auto_delete_after_verify);
      setDriveRetentionHours(cfg.drive_retention_hours);
      setDriveOAuthToken(getGoogleDriveToken());
      const localYtId = typeof window !== 'undefined' ? localStorage.getItem('autopublish_yt_client_id') || localStorage.getItem('autopublish_drive_client_id') : '';
      const localYtSec = typeof window !== 'undefined' ? localStorage.getItem('autopublish_yt_client_secret') || localStorage.getItem('autopublish_drive_client_secret') : '';
      setYoutubeClientId(cfg.youtube_client_id || cfg.drive_client_id || localYtId || '');
      setYoutubeClientSecret(cfg.youtube_client_secret || cfg.drive_client_secret || localYtSec || '');
      setClipearteActivo(Boolean(cfg.clipearte_auto_monetizar_activo));
      setClipearteActivadoDesde(cfg.clipearte_auto_activado_desde || '');
      setClipearteEmail(cfg.clipearte_email || '');
      setClipeartePassword(cfg.clipearte_password || '');
      setClipearteVistasYoutube(Number(cfg.clipearte_vistas_min_youtube || 1000));
      setClipearteVistasOtras(Number(cfg.clipearte_vistas_min_otras_redes || 700));
      setClipearteHorasLimite(Number(cfg.clipearte_horas_limite_auto || 48));
      setClipearteExcludedIds(Array.isArray(cfg.clipearte_excluded_video_ids) ? cfg.clipearte_excluded_video_ids : []);
      setMonidApiKey(cfg.monid_api_key || '');
      setMonidDryRun(Boolean(cfg.monid_dry_run));
      setMonidMaxPaidSpendUsd(Number(cfg.monid_max_paid_spend_usd ?? 0.15));
      setMonidPaidFallback(Boolean(cfg.monid_paid_fallback_on_rate_limit));
      setMonidAnomalyWindow(Number(cfg.monid_anomaly_window_n ?? 10));
      setMonidAnomalyThreshold(Number(cfg.monid_anomaly_threshold_pct ?? 40));
      setCurrentOrigin(typeof window !== 'undefined' ? window.location.origin : '');
    });

    Promise.all([loadExternalApiConfig(), loadExternalApiLogs()])
      .then(([extCfg, logs]) => {
        setExtEnabled(extCfg.enabled);
        setExtApiKey(extCfg.api_key);
        setExtMaxRetries(extCfg.max_retries);
        setExtClaimTtl(extCfg.claim_ttl_minutes);
        setExtSilenceTelegram(extCfg.silence_telegram_when_active);
        setExtGraceMinutes(extCfg.telegram_grace_minutes);
        setExtManagedPlatforms(extCfg.managed_platforms);
        setExtDefaultLocalFolder(extCfg.default_local_folder || '');
        setExtLogs(logs);
      })
      .catch(() => {});
  }, []);

  const handleCopyOrigin = () => {
    if (typeof window !== 'undefined') {
      navigator.clipboard.writeText(window.location.origin);
      setCopiedOrigin(true);
      setTimeout(() => setCopiedOrigin(false), 3000);
    }
  };

  // ── Telegram Handlers ──
  const handleSaveTelegram = async () => {
    setSavingTelegram(true);
    const result = await saveAppConfig({
      telegram_bot_token: telegramToken,
      telegram_group_id: telegramGroupId,
      telegram_admin_chat_id: telegramAdminChatId,
    });
    setSavingTelegram(false);
    setTelegramFeedback({
      success: result.success,
      msg: result.success
        ? '✅ Credenciales de Telegram guardadas en Supabase correctamente.'
        : `⚠️ Error al guardar: ${result.error}`,
    });
    setTimeout(() => setTelegramFeedback(null), 4000);
  };

  const handleTestTelegram = async () => {
    setTestingTelegram(true);
    setTelegramFeedback(null);

    // Guardar primero
    await handleSaveTelegram();

    const targetChat = telegramGroupId.trim() || telegramAdminChatId.trim();
    if (!targetChat) {
      setTestingTelegram(false);
      setTelegramFeedback({
        success: false,
        msg: 'Ingresa el ID del Grupo o el Chat ID del Administrador para realizar la prueba.'
      });
      return;
    }

    const testMsg = `🚀 <b>AutoPublish</b> · ✅ Bot enlazado · 🕒 ${new Date().toLocaleTimeString()}`;
    const res = await sendTelegramMessage(telegramToken, targetChat, testMsg);

    setTestingTelegram(false);
    if (res.success) {
      setTelegramConnected(true);
      setTelegramFeedback({ success: true, msg: `🎉 ${res.message}` });
    } else {
      setTelegramConnected(false);
      setTelegramFeedback({ success: false, msg: `⚠️ ${res.message}` });
    }
  };

  const [simulatingCmd, setSimulatingCmd] = useState<string | null>(null);
  const [commandTestOutput, setCommandTestOutput] = useState<{ cmd: string; output: string } | null>(null);

  const handleActivateWebhook = async () => {
    if (!telegramToken.trim()) {
      setWebhookFeedback({ success: false, msg: 'Ingresa primero el Token del Bot.' });
      return;
    }
    setActivatingWebhook(true);
    setWebhookFeedback(null);
    try {
      // 1. Guardar primero en Supabase
      await handleSaveTelegram();

      const cleanToken = telegramToken.trim();
      const webhookUrl = `${window.location.origin}/api/telegram/webhook?token=${encodeURIComponent(cleanToken)}`;
      
      const res = await fetch(
        `https://api.telegram.org/bot${cleanToken}/setWebhook?url=${encodeURIComponent(webhookUrl)}&drop_pending_updates=true`
      );
      const data = await res.json();

      // 2. Registrar el menú de comandos en Telegram para que aparezca el botón emergente
      try {
        await fetch(`https://api.telegram.org/bot${cleanToken}/setMyCommands`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            commands: [
              { command: 'hoy', description: 'Videos programados para hoy' },
              { command: 'metas', description: 'Videos faltantes por red social' },
              { command: 'siguiente', description: 'Próximo video con enlace y copy' },
              { command: 'ayuda', description: 'Menú de comandos de AutoPublish' },
            ],
          }),
        });
      } catch (cmdErr) {
        console.warn('Error registrando comandos de menú en Telegram:', cmdErr);
      }

      setActivatingWebhook(false);
      if (data.ok) {
        setWebhookFeedback({
          success: true,
          msg: `🎉 Webhook 24/7 enlazado y menú de comandos configurado. Tu bot responderá /hoy, /metas y /siguiente en tus grupos de Telegram.`,
        });
      } else {
        setWebhookFeedback({
          success: false,
          msg: `⚠️ Error de Telegram al registrar Webhook: ${data.description}`,
        });
      }
    } catch (err: any) {
      setActivatingWebhook(false);
      setWebhookFeedback({
        success: false,
        msg: `Error de red al registrar Webhook: ${err?.message || 'Error de conexión'}`,
      });
    }
  };

  const handleDeleteWebhook = async () => {
    if (!telegramToken.trim()) {
      setWebhookFeedback({ success: false, msg: 'Ingresa primero el Token del Bot.' });
      return;
    }
    setActivatingWebhook(true);
    setWebhookFeedback(null);
    try {
      const cleanToken = telegramToken.trim();
      const res = await fetch(`https://api.telegram.org/bot${cleanToken}/deleteWebhook?drop_pending_updates=false`);
      const data = await res.json();
      setActivatingWebhook(false);
      if (data.ok) {
        setWebhookFeedback({
          success: true,
          msg: 'ℹ️ Webhook desactivado en Telegram. El bot ahora opera en modo Polling mientras tengas la aplicación web abierta.',
        });
      } else {
        setWebhookFeedback({ success: false, msg: `⚠️ ${data.description}` });
      }
    } catch (err: any) {
      setActivatingWebhook(false);
      setWebhookFeedback({ success: false, msg: `Error al desactivar Webhook: ${err?.message}` });
    }
  };

  const handleSimulateCommand = async (cmd: string) => {
    setSimulatingCmd(cmd);
    setCommandTestOutput(null);
    try {
      const res = await fetch(
        `/api/telegram/webhook?simulate=${encodeURIComponent(cmd)}&token=${encodeURIComponent(telegramToken.trim())}`
      );
      const data = await res.json();
      if (data.ok && data.result) {
        setCommandTestOutput({
          cmd,
          output: data.result.message || (data.result.responseSent ? 'Comando ejecutado con éxito' : 'Sin respuesta'),
        });
      } else {
        setCommandTestOutput({
          cmd,
          output: `Error simulando comando: ${data.error || 'Respuesta inválida'}`,
        });
      }
    } catch (err: any) {
      setCommandTestOutput({
        cmd,
        output: `Error de red: ${err.message}`,
      });
    } finally {
      setSimulatingCmd(null);
    }
  };

  const handleCheckWebhook = async () => {
    if (!telegramToken.trim()) {
      setWebhookFeedback({ success: false, msg: 'Ingresa primero el Token del Bot.' });
      return;
    }
    setActivatingWebhook(true);
    setWebhookFeedback(null);
    try {
      const res = await fetch(`https://api.telegram.org/bot${telegramToken.trim()}/getWebhookInfo`);
      const data = await res.json();
      setActivatingWebhook(false);
      if (data.ok && data.result) {
        const info = data.result;
        const statusMsg = info.url
          ? `✅ Webhook activo en Telegram: ${info.url} (Actualizaciones pendientes: ${info.pending_update_count || 0})`
          : `ℹ️ No hay Webhook activo. El bot opera en modo Polling automático cada vez que tienes la aplicación web abierta.`;
        setWebhookFeedback({ success: Boolean(info.url), msg: statusMsg });
      } else {
        setWebhookFeedback({ success: false, msg: `⚠️ ${data.description}` });
      }
    } catch (err: any) {
      setActivatingWebhook(false);
      setWebhookFeedback({ success: false, msg: `Error al consultar estado: ${err?.message}` });
    }
  };

  // ── Gemini Handlers ──
  const handleSaveGemini = async () => {
    setSavingGemini(true);
    const result = await saveAppConfig({
      gemini_api_key: geminiApiKey,
      gemini_model: geminiModel,
      gemini_system_prompt: geminiPrompt,
      gemini_temperature: geminiTemperature,
    });
    setSavingGemini(false);
    setGeminiFeedback({
      success: result.success,
      msg: result.success
        ? '✅ Clave y configuración de Gemini AI guardadas en Supabase.'
        : `⚠️ Error al guardar: ${result.error}`,
    });
    setTimeout(() => setGeminiFeedback(null), 4000);
  };

  const handleTestGemini = async () => {
    setTestingGemini(true);
    setGeminiFeedback(null);
    await handleSaveGemini();

    const res = await generateWithGemini(
      geminiApiKey,
      geminiModel,
      'Escribe un copy corto de 1 frase con 2 hashtags para promocionar un reel de moda urbana.',
      geminiPrompt,
      geminiTemperature
    );

    setTestingGemini(false);
    if (res.success) {
      setGeminiConnected(true);
      setGeminiFeedback({ success: true, msg: `✨ Respuesta de Gemini: "${res.text}"` });
    } else {
      setGeminiFeedback({ success: false, msg: res.error || 'Fallo de prueba de Gemini.' });
    }
  };

  // ── Drive Handlers ──
  const handleSaveDrive = async () => {
    setSavingDrive(true);
    const result = await saveAppConfig({
      drive_client_id: driveClientId,
      drive_client_secret: driveClientSecret,
      drive_folder_id: driveFolderId,
      drive_auto_download: driveAutoDownload,
      drive_auto_delete_after_verify: driveAutoDelete,
      drive_retention_hours: Number(driveRetentionHours),
    });
    setSavingDrive(false);
    setDriveFeedback({
      success: result.success,
      msg: result.success
        ? '✅ Configuración de Google Drive guardada en Supabase.'
        : `⚠️ Error al guardar: ${result.error}`,
    });
    setTimeout(() => setDriveFeedback(null), 4000);
  };

  const handleConnectDriveOAuth = async () => {
    if (!driveClientId) {
      setDriveFeedback({
        success: false,
        msg: 'Ingresa primero el Client ID de Google Drive para conectar.',
      });
      return;
    }
    setConnectingDriveOAuth(true);
    setDriveFeedback(null);
    const res = await requestGoogleDriveOAuthToken(driveClientId);
    setConnectingDriveOAuth(false);
    if (res.success && res.token) {
      setDriveOAuthToken(res.token);
      setDriveConnected(true);
      setDriveFeedback({
        success: true,
        msg: '🎉 Cuenta de Google Drive conectada con éxito. Ya puedes subir videos a tu carpeta seleccionada.',
      });
    } else {
      setDriveFeedback({
        success: false,
        msg: res.error || 'Error al conectar con Google Drive.',
      });
    }
  };

  const handleTestDrive = async () => {
    setTestingDrive(true);
    setDriveFeedback(null);
    await handleSaveDrive();

    const res = await verifyDriveFolderAccess(driveFolderId, driveClientId, driveOAuthToken || undefined);
    setTestingDrive(false);
    setDriveConnected(res.success);
    setDriveFeedback({ success: res.success, msg: res.message });
  };

  // ── Supabase Handlers ──
  const handleSaveSupabase = () => {
    setSavingSupabase(true);
    saveStoredSupabaseConfig(supabaseUrl, supabaseKey);
    setTimeout(() => {
      setSavingSupabase(false);
      setSupabaseFeedback({
        success: true,
        msg: '✅ Credenciales de Supabase guardadas en el sistema local.'
      });
      setTimeout(() => setSupabaseFeedback(null), 4000);
    }, 400);
  };

  const handleSyncFromSupabase = async () => {
    setSyncingFromSupabase(true);
    setSupabaseFeedback(null);
    clearConfigCache();

    try {
      const cfg = await loadAppConfig();

      // Rellenar Telegram
      if (cfg.telegram_bot_token) setTelegramToken(cfg.telegram_bot_token);
      if (cfg.telegram_group_id) setTelegramGroupId(cfg.telegram_group_id);
      if (cfg.telegram_admin_chat_id) setTelegramAdminChatId(cfg.telegram_admin_chat_id);
      if (cfg.telegram_bot_token) setTelegramConnected(true);

      // Rellenar Gemini
      if (cfg.gemini_api_key) setGeminiApiKey(cfg.gemini_api_key);
      if (cfg.gemini_model) setGeminiModel(cfg.gemini_model);
      if (cfg.gemini_system_prompt) setGeminiPrompt(cfg.gemini_system_prompt);
      if (cfg.gemini_temperature !== undefined) setGeminiTemperature(Number(cfg.gemini_temperature));
      if (cfg.gemini_api_key) setGeminiConnected(true);

      // Rellenar Google Drive
      if (cfg.drive_client_id) setDriveClientId(cfg.drive_client_id);
      if (cfg.drive_client_secret) setDriveClientSecret(cfg.drive_client_secret);
      if (cfg.drive_folder_id) setDriveFolderId(cfg.drive_folder_id);
      if (cfg.drive_auto_download !== undefined) setDriveAutoDownload(cfg.drive_auto_download);
      if (cfg.drive_auto_delete_after_verify !== undefined) setDriveAutoDelete(cfg.drive_auto_delete_after_verify);
      if (cfg.drive_retention_hours !== undefined) setDriveRetentionHours(Number(cfg.drive_retention_hours));

      // Rellenar YouTube
      if (cfg.youtube_client_id) setYoutubeClientId(cfg.youtube_client_id);
      if (cfg.youtube_client_secret) setYoutubeClientSecret(cfg.youtube_client_secret);

      setSyncingFromSupabase(false);
      setSupabaseConnected(true);

      const itemsPopulated = [
        cfg.telegram_bot_token ? 'Telegram' : null,
        cfg.gemini_api_key ? 'Gemini IA' : null,
        cfg.drive_folder_id || cfg.drive_client_id ? 'Google Drive' : null,
        cfg.youtube_client_id ? 'YouTube Data API' : null,
      ].filter(Boolean);

      const summary = itemsPopulated.length > 0
        ? `Se han rellenado los campos de: ${itemsPopulated.join(', ')}.`
        : 'Se consultó Supabase, pero la tabla de configuración aún no tiene valores guardados.';

      setSupabaseFeedback({
        success: true,
        msg: `🎉 ¡Configuración sincronizada exitosamente desde Supabase! ${summary}`
      });
      setTimeout(() => setSupabaseFeedback(null), 5000);
    } catch (e: any) {
      setSyncingFromSupabase(false);
      setSupabaseFeedback({
        success: false,
        msg: `Error al sincronizar datos desde Supabase: ${e?.message || 'Error desconocido'}`
      });
    }
  };

  const handleTestSupabase = async () => {
    setTestingSupabase(true);
    setSupabaseFeedback(null);
    handleSaveSupabase();

    const res = await testSupabaseConnection(supabaseUrl, supabaseKey);
    setTestingSupabase(false);
    setSupabaseConnected(res.success);
    setSupabaseFeedback({
      success: res.success,
      msg: res.message
    });

    // Si la conexión fue exitosa, sincronizar automáticamente los datos a las demás configuraciones
    if (res.success) {
      await handleSyncFromSupabase();
    }
  };

  const handleCopySql = () => {
    const sqlScript = `-- Copia y pega en el SQL Editor de tu proyecto en Supabase:
CREATE TABLE IF NOT EXISTS public.cuentas (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  plataforma TEXT NOT NULL,
  profile_url TEXT,
  activo BOOLEAN DEFAULT TRUE,
  avatar_color TEXT DEFAULT '#10b981',
  publicaciones_estimadas_diarias INT DEFAULT 3,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.campanas (
  id TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  tasa_pago_por_mil_vistas NUMERIC(10, 2) DEFAULT 2.50,
  prompt_reglas_ia TEXT,
  reglas_por_red JSONB DEFAULT '{"tiktok":"","instagram":"","facebook":"","youtube":""}'::JSONB,
  hashtags_base TEXT,
  activo BOOLEAN DEFAULT TRUE,
  cuentas_ids JSONB DEFAULT '[]'::JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.publicaciones (
  id TEXT PRIMARY KEY,
  cuenta_id TEXT REFERENCES public.cuentas(id) ON DELETE CASCADE,
  campana_id TEXT REFERENCES public.campanas(id),
  titulo TEXT NOT NULL,
  descripcion_aprobada_ia TEXT,
  thumbnail_color TEXT DEFAULT '#10b981',
  thumbnail_url TEXT,
  drive_file_url TEXT,
  programado_para TIMESTAMPTZ NOT NULL,
  enviado_en TIMESTAMPTZ,
  publicado_en TIMESTAMPTZ,
  estado TEXT NOT NULL DEFAULT 'PROGRAMADO',
  vistas_obtenidas BIGINT DEFAULT 0,
  ganancias_estimadas NUMERIC(10, 2) DEFAULT 0.00,
  auto_reprogramacion BOOLEAN DEFAULT FALSE,
  reintentos_alerta INT DEFAULT 0,
  post_url_publica TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.metricas_extraidas_scraper (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  publicacion_id TEXT REFERENCES public.publicaciones(id) ON DELETE CASCADE,
  cuenta_id TEXT REFERENCES public.cuentas(id) ON DELETE CASCADE,
  vistas BIGINT DEFAULT 0,
  likes BIGINT DEFAULT 0,
  comentarios BIGINT DEFAULT 0,
  estado_confirmado BOOLEAN DEFAULT TRUE,
  fecha_extraccion TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.logs_alertas_telegram (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_id TEXT,
  publicacion_id TEXT,
  tipo_alerta TEXT NOT NULL,
  mensaje TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  enviado_exitoso BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.notificaciones (
  id TEXT PRIMARY KEY,
  tipo TEXT NOT NULL,
  titulo TEXT NOT NULL,
  mensaje TEXT NOT NULL,
  leido BOOLEAN DEFAULT FALSE,
  video_id TEXT,
  cuenta_id TEXT,
  origen TEXT DEFAULT 'sistema',
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.configuracion_app ADD COLUMN IF NOT EXISTS youtube_client_id TEXT DEFAULT '';
ALTER TABLE public.configuracion_app ADD COLUMN IF NOT EXISTS youtube_client_secret TEXT DEFAULT '';
ALTER TABLE public.publicaciones ADD COLUMN IF NOT EXISTS nombre_archivo TEXT;
ALTER TABLE public.publicaciones ADD COLUMN IF NOT EXISTS titulo_youtube TEXT;
ALTER TABLE public.publicaciones ADD COLUMN IF NOT EXISTS thumbnail_url TEXT;
ALTER TABLE public.publicaciones ADD COLUMN IF NOT EXISTS post_url_publica TEXT;
ALTER TABLE public.publicaciones ADD COLUMN IF NOT EXISTS ultimo_aviso_en TIMESTAMPTZ;
ALTER TABLE public.publicaciones ADD COLUMN IF NOT EXISTS confirmado_manualmente BOOLEAN DEFAULT FALSE;
ALTER TABLE public.metricas_extraidas_scraper ADD COLUMN IF NOT EXISTS compartidos BIGINT DEFAULT 0;
ALTER TABLE public.metricas_extraidas_scraper ADD COLUMN IF NOT EXISTS guardados BIGINT DEFAULT 0;
ALTER TABLE public.metricas_extraidas_scraper ADD COLUMN IF NOT EXISTS alcance BIGINT DEFAULT 0;
ALTER TABLE public.metricas_extraidas_scraper ADD COLUMN IF NOT EXISTS post_url TEXT;
ALTER TABLE public.metricas_extraidas_scraper ADD COLUMN IF NOT EXISTS fuente TEXT DEFAULT 'scraper';
CREATE TABLE IF NOT EXISTS public.youtube_tokens (
  canal_id TEXT PRIMARY KEY,
  access_token TEXT NOT NULL DEFAULT '',
  refresh_token TEXT NOT NULL DEFAULT '',
  client_id TEXT DEFAULT '',
  client_secret TEXT DEFAULT '',
  token_uri TEXT DEFAULT 'https://oauth2.googleapis.com/token',
  scopes TEXT DEFAULT 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/youtube.readonly',
  method TEXT DEFAULT 'manual_token',
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.youtube_tokens ADD COLUMN IF NOT EXISTS client_id TEXT DEFAULT '';
ALTER TABLE public.youtube_tokens ADD COLUMN IF NOT EXISTS client_secret TEXT DEFAULT '';
ALTER TABLE public.youtube_tokens ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'youtube_tokens' AND policyname = 'anon_full_access') THEN
    CREATE POLICY "anon_full_access" ON public.youtube_tokens FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;`;

    navigator.clipboard.writeText(sqlScript);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 3000);
  };

  const handleSaveYoutube = async () => {
    setSavingYoutube(true);
    const cleanId = youtubeClientId.trim();
    const cleanSecret = youtubeClientSecret.trim();

    if (typeof window !== 'undefined') {
      if (cleanId) {
        localStorage.setItem('autopublish_yt_client_id', cleanId);
        localStorage.setItem('autopublish_drive_client_id', cleanId);
      }
      if (cleanSecret) {
        localStorage.setItem('autopublish_yt_client_secret', cleanSecret);
        localStorage.setItem('autopublish_drive_client_secret', cleanSecret);
      }
    }

    const result = await saveAppConfig({
      youtube_client_id: cleanId,
      youtube_client_secret: cleanSecret,
      drive_client_id: cleanId,
      drive_client_secret: cleanSecret,
    });
    setSavingYoutube(false);
    setYoutubeFeedback({
      success: result.success,
      msg: result.success ? 'Credenciales de YouTube Data API guardadas exitosamente.' : `Error: ${result.error}`,
    });
    setTimeout(() => setYoutubeFeedback(null), 4000);
  };

  const handleCopyDriveToYoutube = () => {
    setYoutubeClientId(driveClientId);
    setYoutubeClientSecret(driveClientSecret);
    setYoutubeFeedback({
      success: true,
      msg: 'Credenciales de Google Drive copiadas a YouTube.',
    });
    setTimeout(() => setYoutubeFeedback(null), 3000);
  };

  // ── Clipearte Handlers ──
  const handleToggleClipearte = async (nextActive: boolean) => {
    setClipearteActivo(nextActive);
    let nextActivadoDesde = clipearteActivadoDesde;
    let nextExcludedIds = [...clipearteExcludedIds];

    if (nextActive) {
      // Al encender el sistema, fijar marca de tiempo actual y excluir todos los videos ya publicados de hoy o antes
      nextActivadoDesde = new Date().toISOString();
      setClipearteActivadoDesde(nextActivadoDesde);
      try {
        const db = getSupabase();
        const { data: existingPubs } = await db
          .from('publicaciones')
          .select('id')
          .in('estado', ['PUBLICADO', 'ENVIADO']);
        if (existingPubs && existingPubs.length > 0) {
          const allIds = Array.from(new Set([...nextExcludedIds, ...existingPubs.map((p: any) => String(p.id))]));
          nextExcludedIds = allIds;
          setClipearteExcludedIds(allIds);
        }
      } catch {}
    }

    await saveAppConfig({
      clipearte_auto_monetizar_activo: nextActive,
      clipearte_auto_activado_desde: nextActivadoDesde,
      clipearte_excluded_video_ids: nextExcludedIds,
    });

    setClipearteFeedback({
      success: true,
      msg: nextActive
        ? `✅ Auto-Monetización en Clipearte ACTIVADA. Solo se auto-monetizarán las publicaciones nuevas que se publiquen a partir de este momento (${new Date(nextActivadoDesde).toLocaleTimeString()}). Los videos ya publicados hoy o antes están protegidos y no se subirán de golpe.`
        : '⏸️ Auto-Monetización en Clipearte DESACTIVADA. Ningún video se subirá automáticamente.',
    });
  };

  const handleSaveClipearte = async () => {
    setSavingClipearte(true);
    setClipearteFeedback(null);

    let effectiveSince = clipearteActivadoDesde;
    let effectiveExcluded = [...clipearteExcludedIds];
    if (clipearteActivo && !effectiveSince) {
      effectiveSince = new Date().toISOString();
      setClipearteActivadoDesde(effectiveSince);
      try {
        const db = getSupabase();
        const { data: existingPubs } = await db
          .from('publicaciones')
          .select('id')
          .in('estado', ['PUBLICADO', 'ENVIADO']);
        if (existingPubs) {
          effectiveExcluded = Array.from(new Set([...effectiveExcluded, ...existingPubs.map((p: any) => String(p.id))]));
          setClipearteExcludedIds(effectiveExcluded);
        }
      } catch {}
    }

    const result = await saveAppConfig({
      clipearte_auto_monetizar_activo: clipearteActivo,
      clipearte_auto_activado_desde: effectiveSince,
      clipearte_email: clipearteEmail.trim(),
      clipearte_password: clipeartePassword,
      clipearte_vistas_min_youtube: Math.max(1, Number(clipearteVistasYoutube || 1000)),
      clipearte_vistas_min_otras_redes: Math.max(1, Number(clipearteVistasOtras || 700)),
      clipearte_horas_limite_auto: Math.max(1, Number(clipearteHorasLimite || 48)),
      clipearte_excluded_video_ids: effectiveExcluded,
    });

    setSavingClipearte(false);
    setClipearteFeedback({
      success: result.success,
      msg: result.success
        ? '✅ Configuración de Clipearte y metas de vistas para auto-monetizar guardadas correctamente.'
        : `⚠️ Error al guardar configuración de Clipearte: ${result.error}`,
    });
  };

  const handleTestClipearte = async () => {
    setTestingClipearte(true);
    setClipearteFeedback(null);
    await handleSaveClipearte();

    const res = await testClipearteConnection(clipearteEmail, clipeartePassword);
    setTestingClipearte(false);
    if (res.ok) {
      const campsCount = res.campaigns?.length || 0;
      const accsCount = res.accounts?.length || 0;
      const campsList = (res.campaigns || []).map((c) => c.name).slice(0, 4).join(', ');
      setClipearteFeedback({
        success: true,
        msg: `🎉 Conexión exitosa con Clipearte. Campañas detectadas: ${campsCount}${campsList ? ` (${campsList})` : ''} · Cuentas detectadas: ${accsCount}.`,
      });
    } else {
      setClipearteFeedback({
        success: false,
        msg: `⚠️ ${res.error || 'No se pudo iniciar sesión en Clipearte.'}`,
      });
    }
  };

  const handleSaveAll = () => {
    handleSaveTelegram();
    handleSaveGemini();
    handleSaveDrive();
    handleSaveYoutube();
    handleSaveClipearte();
    handleSaveSupabase();
    setGlobalSaved(true);
    setTimeout(() => setGlobalSaved(false), 3500);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-6 max-w-4xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">Integraciones y Conexiones de APIs</h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Configura Supabase DB, Telegram Bot, Gemini AI y Google Drive para publicación automática y monitoreo
          </p>
        </div>
        <button
          onClick={handleSaveAll}
          className="px-5 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-orange-600 text-xs font-bold text-white shadow-lg shadow-orange-500/20 active:scale-95 transition-all hover:brightness-110"
        >
          Guardar Todas las Integraciones
        </button>
      </div>

      {globalSaved && (
        <motion.div
          initial={{ opacity: 0, y: -5 }}
          animate={{ opacity: 1, y: 0 }}
          className="p-3.5 rounded-xl bg-orange-500/15 border border-orange-500/30 text-orange-200 text-xs flex items-center gap-2 shadow-sm"
        >
          <CheckCircle2 size={15} className="text-orange-400 shrink-0" />
          <span>Todas las claves de API, base de datos y credenciales han sido guardadas y sincronizadas.</span>
        </motion.div>
      )}

      {/* ── CARD 1: BASE DE DATOS SUPABASE (NUEVA INTEGRACIÓN) ── */}
      <GlassCard>
        <div className="flex items-center justify-between pb-4 border-b border-white/10 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400 shrink-0">
              <Database size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-white">Base de Datos Supabase (PostgreSQL)</h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-orange-500/10 text-orange-400 border border-orange-500/20 font-semibold">
                  Almacenamiento y Scraping
                </span>
              </div>
              <p className="text-[11px] text-zinc-400">
                Gestión y guardado de cuentas, publicaciones programadas y métricas extraídas por el scraper
              </p>
            </div>
          </div>
          <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border ${
            supabaseConnected
              ? 'bg-orange-500/10 border-orange-500/20 text-orange-400'
              : 'bg-amber-500/10 border-amber-500/20 text-amber-400'
          }`}>
            {supabaseConnected ? <CheckCircle size={12} /> : <XCircle size={12} />}
            {supabaseConnected ? 'Conectado a Supabase' : 'Pendiente Configuración'}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
          <div>
            <label className="text-xs font-semibold text-zinc-300 block mb-1">
              Project URL de Supabase
            </label>
            <input
              type="text"
              value={supabaseUrl}
              onChange={(e) => {
                // Limpiar automaticamente el /rest/v1/ si lo pegan por error
                const cleaned = e.target.value.trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
                setSupabaseUrl(cleaned);
              }}
              placeholder="https://tuproyecto.supabase.co"
              className="w-full rounded-xl px-3 py-2 text-xs text-white border border-white/10 focus:border-orange-500/50 outline-none bg-[#121111]"
            />
            <p className="mt-1 text-[10px] text-amber-400/70">
              Solo la URL base, sin <code className="bg-amber-900/30 px-1 rounded">/rest/v1/</code> al final
            </p>
          </div>

          <div>
            <label className="text-xs font-semibold text-zinc-300 block mb-1">
              Anon Key / Public API Key
            </label>
            <div className="relative">
              <input
                type={showSupabaseKey ? 'text' : 'password'}
                value={supabaseKey}
                onChange={(e) => setSupabaseKey(e.target.value)}
                placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                className="w-full rounded-xl px-3 py-2 pr-9 text-xs text-white border border-white/10 focus:border-orange-500/50 outline-none bg-[#121111] font-mono"
              />
              <button
                type="button"
                onClick={() => setShowSupabaseKey(!showSupabaseKey)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
              >
                {showSupabaseKey ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-white/10">
          <button
            type="button"
            onClick={handleCopySql}
            className="w-full sm:w-auto flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl border border-white/10 text-xs text-zinc-300 hover:text-white hover:bg-white/5 transition-colors"
          >
            {copiedSql ? <Check size={12} className="text-orange-400" /> : <Copy size={12} />}
            <span>{copiedSql ? '¡SQL Copiado!' : 'Copiar Script SQL de Tablas'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleSaveSupabase}
              disabled={savingSupabase}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-orange-500/30 text-xs font-semibold text-orange-400 hover:bg-orange-500/10 transition-all"
            >
              {savingSupabase ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
              <span>Actualizar y Guardar Supabase</span>
            </button>

            <button
              type="button"
              onClick={handleTestSupabase}
              disabled={testingSupabase}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-orange-500/20 border border-orange-500/40 text-orange-200 text-xs font-bold hover:bg-orange-500/30 transition-all disabled:opacity-50"
            >
              {testingSupabase ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              <span>Probar Conexión Supabase</span>
            </button>

            <button
              type="button"
              onClick={handleSyncFromSupabase}
              disabled={syncingFromSupabase}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-200 text-xs font-bold hover:bg-amber-500/30 transition-all disabled:opacity-50 shadow-sm"
              title="Carga los valores guardados en la tabla de Supabase y rellena automáticamente Telegram, Gemini y Google Drive"
            >
              {syncingFromSupabase ? <Loader2 size={12} className="animate-spin" /> : <DownloadCloud size={13} />}
              <span>Cargar Datos a Telegram, Gemini y Drive</span>
            </button>
          </div>
        </div>

        {supabaseFeedback && (
          <div className={`mt-3 p-2.5 rounded-xl border text-xs ${
            supabaseFeedback.success
              ? 'bg-orange-500/10 border-orange-500/20 text-orange-200'
              : 'bg-red-500/10 border-red-500/20 text-red-300'
          }`}>
            {supabaseFeedback.msg}
          </div>
        )}
      </GlassCard>

      {/* ── CARD 2: TELEGRAM BOT & GRUPOS (ACTUALIZACIÓN & PRUEBA DEDICADA) ── */}
      <GlassCard>
        <div className="flex items-center justify-between pb-4 border-b border-[var(--border)] mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-500/20 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0">
              <Send size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-white">Telegram Bot & Grupos</h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20 font-semibold">
                  Alertas y Notificaciones
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                Envío de avisos de tolerancia, recordatorios de meta diaria y alertas al grupo
              </p>
            </div>
          </div>
          <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border ${
            telegramConnected
              ? 'bg-orange-500/10 border-orange-500/20 text-orange-400'
              : 'bg-red-500/10 border-red-500/20 text-red-400'
          }`}>
            {telegramConnected ? <CheckCircle size={12} /> : <XCircle size={12} />}
            {telegramConnected ? 'Bot Enlazado' : 'Sin Conectar'}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
          <div>
            <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
              Token del Bot (@BotFather)
            </label>
            <div className="relative">
              <input
                type={showTelegramToken ? 'text' : 'password'}
                value={telegramToken}
                onChange={(e) => setTelegramToken(e.target.value)}
                placeholder="123456:ABC-DEF..."
                className="w-full glass rounded-xl px-3 py-2 pr-9 text-xs text-white border border-[var(--border)] focus:border-blue-500/50 outline-none bg-transparent font-mono"
              />
              <button
                type="button"
                onClick={() => setShowTelegramToken(!showTelegramToken)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white"
              >
                {showTelegramToken ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
              ID del Grupo Principal (Alertas y Metas)
            </label>
            <input
              type="text"
              value={telegramGroupId}
              onChange={(e) => setTelegramGroupId(e.target.value)}
              placeholder="-1001928471928"
              className="w-full glass rounded-xl px-3 py-2 text-xs text-white border border-[var(--border)] focus:border-blue-500/50 outline-none bg-transparent font-mono"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
              ID de Chat de Urgencias (Admin)
            </label>
            <input
              type="text"
              value={telegramAdminChatId}
              onChange={(e) => setTelegramAdminChatId(e.target.value)}
              placeholder="98765432"
              className="w-full glass rounded-xl px-3 py-2 text-xs text-white border border-[var(--border)] focus:border-blue-500/50 outline-none bg-transparent font-mono"
            />
          </div>
        </div>

        {/* Action Buttons for Telegram */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-[var(--border)]">
          <p className="text-xs text-[var(--text-muted)]">
            💡 Puedes configurar la meta diaria de publicaciones en cada cuenta desde la pestaña <strong className="text-white">Cuentas</strong>.
          </p>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            {/* Botón para Actualizar y Guardar Telegram */}
            <button
              type="button"
              onClick={handleSaveTelegram}
              disabled={savingTelegram}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl glass border border-blue-500/30 text-xs font-semibold text-blue-400 hover:bg-blue-500/10 transition-all shadow-sm"
            >
              {savingTelegram ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
              <span>Actualizar y Guardar Telegram</span>
            </button>

            {/* Botón para Probar Envío del Bot */}
            <button
              type="button"
              onClick={handleTestTelegram}
              disabled={testingTelegram}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-blue-500/20 border border-blue-500/40 text-blue-300 text-xs font-bold hover:bg-blue-500/30 transition-all disabled:opacity-50 shadow-md"
            >
              {testingTelegram ? <><Loader2 size={12} className="animate-spin" /> Enviando...</> : <><Bot size={13} /> Probar Envío del Bot</>}
            </button>
          </div>
        </div>

        {telegramFeedback && (
          <div className={`mt-3 p-2.5 rounded-xl border text-xs leading-relaxed ${
            telegramFeedback.success
              ? 'bg-blue-500/10 border-blue-500/20 text-blue-300'
              : 'bg-red-500/10 border-red-500/20 text-red-300'
          }`}>
            {telegramFeedback.msg}
          </div>
        )}

        {/* Sección de Comandos de Telegram en Grupos */}
        <div className="mt-4 pt-4 border-t border-[var(--border)]">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div>
              <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                <Sparkles size={13} className="text-blue-400" />
                Comandos Interactivos del Bot en Grupos de Telegram
              </h4>
              <p className="text-[11px] text-[var(--text-muted)]">
                Escribe estos comandos en tu grupo o en privado con tu bot para recibir respuestas al instante:
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCheckWebhook}
                disabled={activatingWebhook}
                className="px-2.5 py-1 rounded-lg border border-[var(--border)] hover:bg-white/[0.05] text-[11px] text-[var(--text-muted)] hover:text-white transition-all disabled:opacity-50"
              >
                Ver Estado Webhook
              </button>
              <button
                type="button"
                onClick={handleDeleteWebhook}
                disabled={activatingWebhook}
                className="px-2.5 py-1 rounded-lg border border-red-500/30 hover:bg-red-500/10 text-[11px] text-red-300 transition-all disabled:opacity-50"
                title="Desactiva el Webhook de Telegram para que el bot responda por Polling local"
              >
                Desactivar Webhook (Usar Polling)
              </button>
              <button
                type="button"
                onClick={handleActivateWebhook}
                disabled={activatingWebhook}
                className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-blue-500/20 border border-blue-500/40 text-blue-300 text-[11px] font-bold hover:bg-blue-500/30 transition-all disabled:opacity-50 shadow-sm"
              >
                {activatingWebhook ? <Loader2 size={11} className="animate-spin" /> : <Zap size={11} />}
                <span>Activar Webhook 24/7</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-2">
            <div className="p-2.5 rounded-xl bg-white/[0.02] border border-[var(--border)] flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold text-blue-400">/hoy</span>
                  <span className="text-[10px] text-[var(--text-muted)]">o /programados</span>
                </div>
                <p className="text-[10px] text-[var(--text-muted)] mt-1 leading-relaxed">
                  Lista los videos programados para hoy con fecha, campaña y título (sin links ni descripciones).
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleSimulateCommand('/hoy')}
                disabled={simulatingCmd !== null}
                className="mt-2 text-[10px] font-bold text-blue-400 bg-blue-500/10 border border-blue-500/20 rounded-md py-1 px-2 hover:bg-blue-500/20 transition-all flex items-center justify-center gap-1"
              >
                {simulatingCmd === '/hoy' ? <Loader2 size={10} className="animate-spin" /> : '🧪'}
                <span>Probar respuesta /hoy</span>
              </button>
            </div>

            <div className="p-2.5 rounded-xl bg-white/[0.02] border border-[var(--border)] flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold text-orange-400">/metas</span>
                  <span className="text-[10px] text-zinc-400">o /faltantes</span>
                </div>
                <p className="text-[10px] text-zinc-400 mt-1 leading-relaxed">
                  Reporta cuántos videos faltan publicar hoy en cada red social para cumplir la cuota diaria.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleSimulateCommand('/metas')}
                disabled={simulatingCmd !== null}
                className="mt-2 text-[10px] font-bold text-orange-400 bg-orange-500/10 border border-orange-500/20 rounded-md py-1 px-2 hover:bg-orange-500/20 transition-all flex items-center justify-center gap-1"
              >
                {simulatingCmd === '/metas' ? <Loader2 size={10} className="animate-spin" /> : '🧪'}
                <span>Probar respuesta /metas</span>
              </button>
            </div>

            <div className="p-2.5 rounded-xl bg-white/[0.02] border border-white/10 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold text-orange-400">/siguiente</span>
                  <span className="text-[10px] text-zinc-400">o /proximo</span>
                </div>
                <p className="text-[10px] text-zinc-400 mt-1 leading-relaxed">
                  Envía la ficha del próximo video con link de Drive y su descripción aislada en 2 mensajes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleSimulateCommand('/siguiente')}
                disabled={simulatingCmd !== null}
                className="mt-2 text-[10px] font-bold text-orange-400 bg-orange-500/10 border border-orange-500/20 rounded-md py-1 px-2 hover:bg-orange-500/20 transition-all flex items-center justify-center gap-1"
              >
                {simulatingCmd === '/siguiente' ? <Loader2 size={10} className="animate-spin" /> : '🧪'}
                <span>Probar respuesta /siguiente</span>
              </button>
            </div>
          </div>

          {commandTestOutput && (
            <div className="mt-2.5 p-3 rounded-xl bg-white/[0.03] border border-orange-500/30 text-xs">
              <div className="flex items-center justify-between mb-1 pb-1 border-b border-white/[0.06]">
                <span className="font-bold text-orange-400 flex items-center gap-1">
                  <span>🤖 Respuesta simulada de:</span>
                  <code className="text-white font-mono bg-white/10 px-1 rounded">{commandTestOutput.cmd}</code>
                </span>
                <button
                  type="button"
                  onClick={() => setCommandTestOutput(null)}
                  className="text-[10px] text-zinc-400 hover:text-white"
                >
                  Cerrar
                </button>
              </div>
              <div className="font-mono text-[11px] text-white/90 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto mt-1 p-2 bg-black/40 rounded-lg">
                {commandTestOutput.output}
              </div>
            </div>
          )}

          {webhookFeedback && (
            <div
              className={`mt-2.5 p-2 rounded-xl border text-[11px] leading-relaxed ${
                webhookFeedback.success
                  ? 'bg-orange-500/10 border-orange-500/25 text-orange-200'
                  : 'bg-amber-500/10 border-amber-500/25 text-amber-300'
              }`}
            >
              {webhookFeedback.msg}
            </div>
          )}
        </div>
      </GlassCard>

      {/* ── CARD 3: GOOGLE GEMINI IA ── */}
      <GlassCard>
        <div className="flex items-center justify-between pb-4 border-b border-white/10 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-500/20 border border-purple-500/30 flex items-center justify-center text-purple-400 shrink-0">
              <Zap size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-white">Google Gemini IA</h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-500/10 text-purple-400 border border-purple-500/20 font-semibold">
                  Generación de Copys
                </span>
              </div>
              <p className="text-[11px] text-zinc-400">Redacción automática de descripciones y hashtags con IA</p>
            </div>
          </div>
          <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border ${
            geminiConnected
              ? 'bg-orange-500/10 border-orange-500/20 text-orange-400'
              : 'bg-red-500/10 border-red-500/20 text-red-400'
          }`}>
            {geminiConnected ? <CheckCircle size={12} /> : <XCircle size={12} />}
            {geminiConnected ? 'API Operativa' : 'No Conectado'}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
          <div>
            <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
              Gemini API Key
            </label>
            <div className="relative">
              <input
                type={showGeminiKey ? 'text' : 'password'}
                value={geminiApiKey}
                onChange={(e) => setGeminiApiKey(e.target.value)}
                placeholder="AIzaSy..."
                className="w-full glass rounded-xl px-3 py-2 pr-9 text-xs text-white border border-[var(--border)] focus:border-purple-500/50 outline-none bg-transparent font-mono"
              />
              <button
                type="button"
                onClick={() => setShowGeminiKey(!showGeminiKey)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white"
              >
                {showGeminiKey ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
              Modelo Gemini
            </label>
            <select
              value={geminiModel}
              onChange={(e) => setGeminiModel(e.target.value)}
              className="w-full glass rounded-xl px-3 py-2 text-xs text-white border border-[var(--border)] focus:border-purple-500/50 outline-none bg-transparent"
            >
              <option value="gemini-flash-lite-latest" className="bg-[#12121e]">⭐ gemini-flash-lite-latest — Flash Lite activo (Recomendado)</option>
              <option value="gemini-flash-latest" className="bg-[#12121e]">gemini-flash-latest — Flash más reciente</option>
              <option value="gemini-3.1-flash-lite" className="bg-[#12121e]">gemini-3.1-flash-lite — Flash Lite 3.1</option>
              <option value="gemini-3.6-flash" className="bg-[#12121e]">gemini-3.6-flash — Flash 3.6</option>
              <option value="gemini-2.5-flash" className="bg-[#12121e]">gemini-2.5-flash — Flash 2.5</option>
              <option value="gemini-2.5-flash-lite" className="bg-[#12121e]">gemini-2.5-flash-lite — Flash Lite 2.5</option>
            </select>
          </div>
        </div>

        <div className="mb-4">
          <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
            Prompt de Instrucción del Sistema
          </label>
          <AutoResizeTextarea
            minHeight={72}
            maxHeight={280}
            value={geminiPrompt}
            onChange={(e) => setGeminiPrompt(e.target.value)}
            className="glass rounded-xl p-2.5 text-xs text-white border border-[var(--border)] focus:border-purple-500/50 outline-none bg-transparent leading-relaxed"
          />
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-[var(--border)]">
          <div className="flex items-center gap-3 w-full sm:w-auto">
            <span className="text-xs text-[var(--text-muted)]">Temperatura:</span>
            <input
              type="range"
              min="0.1"
              max="1.0"
              step="0.1"
              value={geminiTemperature}
              onChange={(e) => setGeminiTemperature(Number(e.target.value))}
              className="accent-purple-500 cursor-pointer w-28"
            />
            <span className="text-xs font-bold text-white">{geminiTemperature}</span>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleSaveGemini}
              disabled={savingGemini}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl glass border border-purple-500/30 text-xs font-semibold text-purple-400 hover:bg-purple-500/10 transition-all"
            >
              {savingGemini ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
              <span>Actualizar Gemini</span>
            </button>

            <button
              type="button"
              onClick={handleTestGemini}
              disabled={testingGemini}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-purple-500/20 border border-purple-500/40 text-purple-300 text-xs font-bold hover:bg-purple-500/30 transition-all disabled:opacity-50"
            >
              {testingGemini ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
              <span>Probar Gemini en Vivo</span>
            </button>
          </div>
        </div>

        {geminiFeedback && (
          <div className={`mt-3 p-2.5 rounded-xl border text-xs ${
            geminiFeedback.success
              ? 'bg-purple-500/10 border-purple-500/20 text-purple-300'
              : 'bg-red-500/10 border-red-500/20 text-red-300'
          }`}>
            {geminiFeedback.msg}
          </div>
        )}
      </GlassCard>

      {/* ── CARD 4: GOOGLE DRIVE API ── */}
      <GlassCard>
        <div className="flex items-center justify-between pb-4 border-b border-white/10 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400 shrink-0">
              <HardDrive size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-white">Google Drive API</h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-orange-500/10 text-orange-400 border border-orange-500/20 font-semibold">
                  Almacenamiento de Videos
                </span>
              </div>
              <p className="text-[11px] text-zinc-400">Repositorio central de videos MP4 para Playwright</p>
            </div>
          </div>
          <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border ${
            driveConnected
              ? 'bg-orange-500/10 border-orange-500/20 text-orange-400'
              : 'bg-red-500/10 border-red-500/20 text-red-400'
          }`}>
            {driveConnected ? <CheckCircle size={12} /> : <XCircle size={12} />}
            {driveConnected ? 'Sincronizado' : 'Sin Acceso'}
          </div>
        </div>

        {/* Banner de Solución de Origen para Error 401 */}
        <div className="p-3.5 rounded-xl border border-amber-500/25 bg-amber-950/20 mb-4 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold text-amber-300 flex items-center gap-1.5">
              <span>⚠️ Requisito de Google Cloud (Evitar Error 401: invalid_client / no registered origin)</span>
            </span>
          </div>
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            Google exige que registres el dominio exacto de tu aplicación para autorizar la conexión con Google Drive.
          </p>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 rounded-lg bg-black/40 border border-amber-500/20">
            <div className="min-w-0">
              <span className="text-[10px] text-zinc-400 block">Tu Origen actual para agregar en Google Cloud:</span>
              <span className="text-xs font-mono font-bold text-orange-300 truncate block">
                {currentOrigin || 'https://automatizacion-videos-clipearte.vercel.app'}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopyOrigin}
              className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 text-[11px] font-semibold flex items-center justify-center gap-1 shrink-0 transition-colors"
            >
              {copiedOrigin ? <Check size={12} /> : <Copy size={12} />}
              <span>{copiedOrigin ? 'Copiado' : 'Copiar Origen'}</span>
            </button>
          </div>
          <p className="text-[10px] text-amber-400/90 leading-normal">
            👉 En <b>console.cloud.google.com</b> → <b>APIs y servicios</b> → <b>Credenciales</b> → Haz clic en tu <b>ID de cliente OAuth 2.0</b> → En <b>&quot;Orígenes de JavaScript autorizados&quot;</b> haz clic en <b>&quot;+ AGREGAR URI&quot;</b>, pega el origen copiado arriba y haz clic en <b>Guardar</b>.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
          <div>
            <label className="text-xs font-semibold text-zinc-300 block mb-1">
              Client ID (OAuth 2.0)
            </label>
            <input
              type="text"
              value={driveClientId}
              onChange={(e) => setDriveClientId(e.target.value)}
              placeholder="xxxx.apps.googleusercontent.com"
              className="w-full rounded-xl px-3 py-2 text-xs text-white border border-white/10 focus:border-orange-500/50 outline-none bg-[#121111]"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-zinc-300 block mb-1">
              Client Secret
            </label>
            <div className="relative">
              <input
                type={showDriveSecret ? 'text' : 'password'}
                value={driveClientSecret}
                onChange={(e) => setDriveClientSecret(e.target.value)}
                placeholder="GOCSPX-..."
                className="w-full rounded-xl px-3 py-2 pr-9 text-xs text-white border border-white/10 focus:border-orange-500/50 outline-none bg-[#121111] font-mono"
              />
              <button
                type="button"
                onClick={() => setShowDriveSecret(!showDriveSecret)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
              >
                {showDriveSecret ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-zinc-300 block mb-1">
              ID de Carpeta Destino
            </label>
            <input
              type="text"
              value={driveFolderId}
              onChange={(e) => setDriveFolderId(e.target.value)}
              placeholder="1BxiMVs0XRA..."
              className="w-full rounded-xl px-3 py-2 text-xs text-white border border-white/10 focus:border-orange-500/50 outline-none bg-[#121111] font-mono"
            />
          </div>
        </div>

        {/* Política de Eliminación y Retención en Google Drive */}
        <div className="p-3.5 rounded-xl border border-orange-500/20 bg-orange-950/20 mb-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Trash2 size={15} className="text-orange-400" />
              <span className="text-xs font-bold text-white">
                Eliminación Automática de Drive tras Confirmación y Monetización
              </span>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={driveAutoDelete}
                onChange={(e) => setDriveAutoDelete(e.target.checked)}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-white/10 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-orange-500"></div>
            </label>
          </div>

          <p className="text-[11px] text-zinc-400 leading-relaxed">
            Cuando una publicación ha sido <strong className="text-white">confirmada como publicada</strong> y además ha sido <strong className="text-orange-300">monetizada en Clipearte</strong>, el archivo de video se eliminará automáticamente de Google Drive después de los días configurados (por defecto <strong className="text-orange-300">5 días</strong>) para aprovechar mejor el espacio disponible.
          </p>

          {driveAutoDelete && (
            <div className="space-y-2.5 pt-2 border-t border-orange-500/15">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs text-zinc-300">
                  <Clock size={13} className="text-orange-400" />
                  <span>Días después de confirmada y monetizada para eliminar de Drive:</span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={Math.max(1, Math.round((driveRetentionHours > 0 ? driveRetentionHours : 120) / 24))}
                    onChange={(e) => {
                      const days = Math.max(1, Math.min(90, Number(e.target.value) || 5));
                      setDriveRetentionHours(days * 24);
                    }}
                    className="w-20 rounded-xl px-3 py-1.5 text-xs text-orange-300 border border-orange-500/30 focus:border-orange-400 outline-none bg-[#121111] font-bold text-center"
                  />
                  <span className="text-xs text-orange-300 font-semibold">días</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { days: 1, label: '1 día' },
                  { days: 3, label: '3 días' },
                  { days: 5, label: '5 días (Recomendado)' },
                  { days: 7, label: '7 días' },
                  { days: 15, label: '15 días' },
                ].map((preset) => {
                  const currentDays = Math.max(1, Math.round((driveRetentionHours > 0 ? driveRetentionHours : 120) / 24));
                  const isActive = currentDays === preset.days;
                  return (
                    <button
                      key={preset.days}
                      type="button"
                      onClick={() => setDriveRetentionHours(preset.days * 24)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all border ${
                        isActive
                          ? 'bg-orange-500/25 border-orange-400/60 text-orange-200 font-bold'
                          : 'bg-white/5 border-white/10 text-zinc-400 hover:text-white hover:bg-white/10'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-white/10">
          <label className="flex items-center gap-2 cursor-pointer text-xs text-zinc-300">
            <input
              type="checkbox"
              checked={driveAutoDownload}
              onChange={(e) => setDriveAutoDownload(e.target.checked)}
              className="rounded accent-orange-500 w-4 h-4 cursor-pointer"
            />
            <span>Descargar videos a caché local para Playwright</span>
          </label>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleSaveDrive}
              disabled={savingDrive}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-orange-500/30 text-xs font-semibold text-orange-400 hover:bg-orange-500/10 transition-all"
            >
              {savingDrive ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
              <span>Actualizar Drive</span>
            </button>

            <button
              type="button"
              onClick={handleConnectDriveOAuth}
              disabled={connectingDriveOAuth}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-orange-500/15 border border-orange-500/30 text-xs font-semibold text-orange-300 hover:bg-orange-500/25 transition-all disabled:opacity-50"
            >
              {connectingDriveOAuth ? <Loader2 size={12} className="animate-spin" /> : <KeyRound size={12} />}
              <span>{driveOAuthToken ? 'Re-conectar Drive' : 'Conectar Google Drive'}</span>
            </button>

            <button
              type="button"
              onClick={handleTestDrive}
              disabled={testingDrive}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-orange-500/20 border border-orange-500/40 text-orange-200 text-xs font-bold hover:bg-orange-500/30 transition-all disabled:opacity-50"
            >
              {testingDrive ? <Loader2 size={12} className="animate-spin" /> : <FolderCheck size={12} />}
              <span>Comprobar Carpeta</span>
            </button>
          </div>
        </div>

        {driveFeedback && (
          <div className={`mt-3 p-2.5 rounded-xl border text-xs ${
            driveFeedback.success
              ? 'bg-orange-500/10 border-orange-500/20 text-orange-200'
              : 'bg-red-500/10 border-red-500/20 text-red-300'
          }`}>
            {driveFeedback.msg}
          </div>
        )}
      </GlassCard>

      {/* ── CARD 5: YOUTUBE DATA API V3 ── */}
      <GlassCard>
        <div className="flex items-center justify-between pb-4 border-b border-[var(--border)] mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-red-400 shrink-0">
              <YoutubeIcon size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-white">YouTube Data API v3</h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-red-500/10 text-red-400 border border-red-500/30 font-semibold">
                  Publicación Automática
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">Subida de videos y YouTube Shorts con token OAuth2 por canal</p>
            </div>
          </div>
        </div>

        {/* Guía de Origen y Callback para Google Cloud */}
        <div className="mb-4 p-3 rounded-xl bg-red-500/[0.06] border border-red-500/20 space-y-2">
          <p className="text-xs font-bold text-white flex items-center gap-1.5">
            <Sparkles size={13} className="text-red-400" />
            Configuración en Google Cloud Console:
          </p>
          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
            Habilita <strong>YouTube Data API v3</strong> en tu proyecto de Google Cloud y agrega esta <strong>URI de redireccionamiento autorizada</strong> en tu Client ID de OAuth 2.0:
          </p>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 rounded-lg bg-black/50 border border-red-500/20">
            <span className="text-xs font-mono font-bold text-red-300 truncate">
              {currentOrigin}/api/youtube/callback
            </span>
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined') {
                  navigator.clipboard.writeText(`${window.location.origin}/api/youtube/callback`);
                }
              }}
              className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/20 text-white text-[10px] font-bold shrink-0 transition-colors"
            >
              Copiar Callback URI
            </button>
          </div>
        </div>

        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1.5">
                Google OAuth Client ID (YouTube)
              </label>
              <input
                type="text"
                value={youtubeClientId}
                onChange={(e) => setYoutubeClientId(e.target.value)}
                placeholder="apps.googleusercontent.com"
                className="w-full px-3 py-2 rounded-xl text-xs glass border border-[var(--border)] focus:border-red-500/60 focus:outline-none font-mono text-white placeholder:text-slate-600"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1.5">
                Google OAuth Client Secret (YouTube)
              </label>
              <div className="relative">
                <input
                  type={showYoutubeSecret ? 'text' : 'password'}
                  value={youtubeClientSecret}
                  onChange={(e) => setYoutubeClientSecret(e.target.value)}
                  placeholder="GOCSPX-..."
                  className="w-full px-3 py-2 pr-9 rounded-xl text-xs glass border border-[var(--border)] focus:border-red-500/60 focus:outline-none font-mono text-white placeholder:text-slate-600"
                />
                <button
                  type="button"
                  onClick={() => setShowYoutubeSecret((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white"
                >
                  {showYoutubeSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {/* Botón para copiar de Google Drive si comparten el mismo proyecto de Google Cloud */}
            {driveClientId && (
              <button
                type="button"
                onClick={handleCopyDriveToYoutube}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 hover:bg-white/10 text-slate-300 text-xs font-semibold transition-all"
                title="Rellena Client ID y Client Secret con los mismos valores de Google Drive"
              >
                <Copy size={12} className="text-orange-400" />
                <span>Usar las mismas credenciales de Drive</span>
              </button>
            )}

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={handleSaveYoutube}
                disabled={savingYoutube}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-500/20 border border-red-500/40 text-red-300 hover:bg-red-500/30 text-xs font-bold transition-all disabled:opacity-50 shadow-sm"
              >
                {savingYoutube ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                <span>Guardar Credenciales YouTube</span>
              </button>
            </div>
          </div>

          {youtubeFeedback && (
            <div className={`p-2.5 rounded-xl border text-xs ${
              youtubeFeedback.success
                ? 'bg-orange-500/10 border-orange-500/20 text-orange-200'
                : 'bg-red-500/10 border-red-500/20 text-red-300'
            }`}>
              {youtubeFeedback.msg}
            </div>
          )}
        </div>
      </GlassCard>

      {/* ── CARD 6: MONETIZACIÓN DE CLIPS EN CLIPEARTE (https://clipearte.com) ── */}
      <GlassCard>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--border)] mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-400 shrink-0">
              <Coins size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-white">Monetización Automática en Clipearte</h3>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${
                    clipearteActivo
                      ? 'bg-orange-500/15 text-orange-300 border-orange-500/30'
                      : 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30'
                  }`}
                >
                  {clipearteActivo ? 'Sistema ACTIVO' : 'Sistema INACTIVO (Apagado)'}
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                Completa automáticamente el formulario en{' '}
                <a
                  href="https://clipearte.com/clipper/subir-clip"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-rose-400 hover:underline inline-flex items-center gap-0.5"
                >
                  clipearte.com/clipper/subir-clip <ExternalLink size={10} />
                </a>{' '}
                cuando tus publicaciones alcancen las vistas meta
              </p>
            </div>
          </div>

          {/* Switch principal Activo / Inactivo */}
          <label className="flex items-center gap-2.5 cursor-pointer select-none bg-white/[0.03] border border-white/10 px-3 py-2 rounded-xl">
            <input
              type="checkbox"
              checked={clipearteActivo}
              onChange={(e) => handleToggleClipearte(e.target.checked)}
              className="rounded border-[var(--border)] accent-rose-500 w-4 h-4 cursor-pointer"
            />
            <span className="text-xs font-bold text-white">
              {clipearteActivo ? 'Auto-Monetización Activa' : 'Activar Auto-Monetización'}
            </span>
          </label>
        </div>

        {/* Aviso de seguridad anti-subida masiva de videos antiguos o de hoy */}
        <div className="mb-4 p-3 rounded-xl bg-rose-500/[0.07] border border-rose-500/25 space-y-1.5">
          <p className="text-xs font-bold text-rose-200 flex items-center gap-1.5">
            <Sparkles size={13} className="text-rose-400 shrink-0" />
            Protección Anti-Subida de Videos Previos:
          </p>
          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
            Mientras este sistema esté <b>apagado</b>, ningún video se subirá automáticamente. Al encenderlo, el sistema guarda la hora exacta de activación
            {clipearteActivadoDesde ? ` (${new Date(clipearteActivadoDesde).toLocaleString()})` : ''} y <b>excluye todos los videos ya publicados de hoy o anteriores</b> ({clipearteExcludedIds.length} excluidos), evitando subir de golpe links no deseados.
          </p>
        </div>

        <div className="space-y-4">
          {/* Credenciales de Clipearte */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1.5">
                Correo de Clipearte (Login)
              </label>
              <input
                type="email"
                value={clipearteEmail}
                onChange={(e) => setClipearteEmail(e.target.value)}
                placeholder="tucorreo@ejemplo.com"
                className="w-full px-3 py-2 rounded-xl text-xs glass border border-[var(--border)] focus:border-rose-500/60 focus:outline-none text-white placeholder:text-slate-600"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1.5">
                Contraseña de Clipearte
              </label>
              <div className="relative">
                <input
                  type={showClipeartePassword ? 'text' : 'password'}
                  value={clipeartePassword}
                  onChange={(e) => setClipeartePassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full px-3 py-2 pr-9 rounded-xl text-xs glass border border-[var(--border)] focus:border-rose-500/60 focus:outline-none font-mono text-white placeholder:text-slate-600"
                />
                <button
                  type="button"
                  onClick={() => setShowClipeartePassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white"
                >
                  {showClipeartePassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>
          </div>

          {/* Configuración de cantidad de vistas para auto-monetizar y tiempo límite */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10">
              <label className="text-xs font-bold text-red-300 block mb-1">
                Vistas Mínimas en YouTube
              </label>
              <input
                type="number"
                min="1"
                value={clipearteVistasYoutube}
                onChange={(e) => setClipearteVistasYoutube(Math.max(1, Number(e.target.value) || 1000))}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-[#121111] border border-white/15 focus:border-red-500/60 focus:outline-none font-mono text-white"
              />
              <p className="text-[10px] text-zinc-400 mt-1">
                Por defecto: <b>1,000 vistas</b> para auto-monetizar Shorts de YouTube.
              </p>
            </div>

            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10">
              <label className="text-xs font-bold text-orange-300 block mb-1">
                Vistas Mínimas en Otras Redes
              </label>
              <input
                type="number"
                min="1"
                value={clipearteVistasOtras}
                onChange={(e) => setClipearteVistasOtras(Math.max(1, Number(e.target.value) || 700))}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-[#121111] border border-white/15 focus:border-orange-500/60 focus:outline-none font-mono text-white"
              />
              <p className="text-[10px] text-zinc-400 mt-1">
                Por defecto: <b>700 vistas</b> para TikTok, Instagram o Facebook.
              </p>
            </div>

            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10">
              <label className="text-xs font-bold text-amber-300 block mb-1">
                Tiempo Límite Auto (Horas)
              </label>
              <input
                type="number"
                min="1"
                value={clipearteHorasLimite}
                onChange={(e) => setClipearteHorasLimite(Math.max(1, Number(e.target.value) || 48))}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-[#121111] border border-white/15 focus:border-amber-500/60 focus:outline-none font-mono text-white"
              />
              <p className="text-[10px] text-zinc-400 mt-1">
                Si pasa este tiempo sin llegar a las vistas, se monetiza con el botón manual.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleSaveClipearte}
              disabled={savingClipearte}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl border border-orange-500/30 text-xs font-semibold text-orange-300 hover:bg-orange-500/10 transition-all disabled:opacity-50"
            >
              {savingClipearte ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
              <span>Guardar Configuración Clipearte</span>
            </button>

            <button
              type="button"
              onClick={handleTestClipearte}
              disabled={testingClipearte}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-orange-500/20 border border-orange-500/40 text-orange-200 hover:bg-orange-500/30 text-xs font-bold transition-all disabled:opacity-50 shadow-sm"
            >
              {testingClipearte ? <Loader2 size={12} className="animate-spin" /> : <Zap size={12} />}
              <span>Probar Conexión con Clipearte</span>
            </button>
          </div>

          {clipearteFeedback && (
            <div
              className={`p-2.5 rounded-xl border text-xs ${
                clipearteFeedback.success
                  ? 'bg-orange-500/10 border-orange-500/20 text-orange-200'
                  : 'bg-red-500/10 border-red-500/20 text-red-300'
              }`}
            >
              {clipearteFeedback.msg}
            </div>
          )}
        </div>
      </GlassCard>

      {/* ── Monid Free Social API & Growth Guardrails ($0.00 prioridad 1, $1.00 protegido) ── */}
      <GlassCard className="p-5">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Sparkles size={17} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-white">
                  Monid Social API · Analítica TikTok & Protección de Saldo ($1.00)
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                  Prioridad 1: /free/tiktok/* ($0.00)
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                Lee hasta 5 reels por cuenta, transcripciones y comentarios respetando 50/hora y 200/día UTC. Bloquea endpoints caros ($1.05).
              </p>
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer select-none bg-white/[0.03] border border-white/10 px-3 py-2 rounded-xl">
            <input
              type="checkbox"
              checked={monidDryRun}
              onChange={(e) => setMonidDryRun(e.target.checked)}
              className="rounded border-[var(--border)] accent-emerald-500 w-4 h-4 cursor-pointer"
            />
            <span className="text-xs font-bold text-white">Modo Dry Run ($0.00)</span>
          </label>
        </div>

        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1.5">
                Monid API Key (`Authorization: Bearer monid_live_...`)
              </label>
              <div className="relative">
                <input
                  type={showMonidKey ? 'text' : 'password'}
                  value={monidApiKey}
                  onChange={(e) => setMonidApiKey(e.target.value)}
                  placeholder="monid_live_..."
                  className="w-full px-3 py-2 pr-9 rounded-xl text-xs glass border border-[var(--border)] focus:border-emerald-500/60 focus:outline-none font-mono text-white placeholder:text-slate-600"
                />
                <button
                  type="button"
                  onClick={() => setShowMonidKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white"
                >
                  {showMonidKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1.5">
                Presupuesto Máx. por Corrida de Pago (`MAX_PAID_SPEND_USD`)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                max="0.85"
                value={monidMaxPaidSpendUsd}
                onChange={(e) =>
                  setMonidMaxPaidSpendUsd(Math.max(0, Math.min(0.85, Number(e.target.value) || 0)))
                }
                className="w-full px-3 py-2 rounded-xl text-xs glass border border-[var(--border)] focus:border-emerald-500/60 focus:outline-none font-mono text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10">
              <label className="text-xs font-bold text-emerald-300 block mb-1">
                Ventana Cohorte BD (`N`)
              </label>
              <input
                type="number"
                min="3"
                max="30"
                value={monidAnomalyWindow}
                onChange={(e) => setMonidAnomalyWindow(Math.max(3, Number(e.target.value) || 10))}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-[#121111] border border-white/15 font-mono text-white"
              />
              <p className="text-[10px] text-zinc-400 mt-1">
                Snapshots históricos en BD para calcular la mediana (0 llamadas API extra).
              </p>
            </div>

            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10">
              <label className="text-xs font-bold text-orange-300 block mb-1">
                Umbral Anomalías (±%)
              </label>
              <input
                type="number"
                min="15"
                max="150"
                value={monidAnomalyThreshold}
                onChange={(e) => setMonidAnomalyThreshold(Math.max(15, Number(e.target.value) || 40))}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-[#121111] border border-white/15 font-mono text-white"
              />
              <p className="text-[10px] text-zinc-400 mt-1">
                Por defecto: ±40% sobre la mediana móvil de la cuenta.
              </p>
            </div>

            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10 flex flex-col justify-between">
              <label className="flex items-center gap-2 text-xs font-bold text-amber-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={monidPaidFallback}
                  onChange={(e) => setMonidPaidFallback(e.target.checked)}
                  className="accent-amber-500 rounded"
                />
                <span>Fallback catálogo en 429</span>
              </label>
              <p className="text-[10px] text-zinc-400 mt-1">
                Apagado por defecto para proteger al 100% el crédito inicial de $1.00.
              </p>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={savingMonid}
              onClick={async () => {
                setSavingMonid(true);
                setMonidFeedback(null);
                const res = await saveAppConfig({
                  monid_api_key: monidApiKey.trim(),
                  monid_dry_run: monidDryRun,
                  monid_max_paid_spend_usd: monidMaxPaidSpendUsd,
                  monid_paid_fallback_on_rate_limit: monidPaidFallback,
                  monid_anomaly_window_n: monidAnomalyWindow,
                  monid_anomaly_threshold_pct: monidAnomalyThreshold,
                });
                setSavingMonid(false);
                setMonidFeedback({
                  success: res.success,
                  msg: res.success
                    ? '✅ Configuración de Monid y guardrails de presupuesto guardados en Supabase.'
                    : `Error al guardar: ${res.error}`,
                });
              }}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/30 text-xs font-bold transition-all disabled:opacity-50"
            >
              {savingMonid ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
              <span>Guardar Configuración Monid</span>
            </button>
          </div>

          {monidFeedback && (
            <div
              className={`p-2.5 rounded-xl border text-xs ${
                monidFeedback.success
                  ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-200'
                  : 'bg-red-500/10 border-red-500/20 text-red-300'
              }`}
            >
              {monidFeedback.msg}
            </div>
          )}
        </div>
      </GlassCard>

      {/* ── API Externa de Publicación Automática (REST / Bot Local) ── */}
      <GlassCard className="p-5">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
              <Bot size={17} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-white">
                  API Externa de Publicación Automática (`/api/external/*`)
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
                  Local → Carpeta → Google Drive
                </span>
                {extLogs.last_heartbeat_at ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                    Pulso: {new Date(extLogs.last_heartbeat_at).toLocaleString('es-VE')} ({extLogs.last_worker_id || 'bot'})
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/5 border border-white/10 text-zinc-400">
                    Sin heartbeat aún
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                Entrega publicaciones vencidas (`programado_para &lt;= ahora`), bloqueo anti-duplicados (`claim`) y confirmación con URL pública verificada.
              </p>
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer select-none bg-white/[0.03] border border-white/10 px-3 py-2 rounded-xl">
            <input
              type="checkbox"
              checked={extEnabled}
              onChange={(e) => setExtEnabled(e.target.checked)}
              className="rounded border-[var(--border)] accent-cyan-500 w-4 h-4 cursor-pointer"
            />
            <span className="text-xs font-bold text-white">API Externa Activa</span>
          </label>
        </div>

        <div className="space-y-4">
          {/* API Key + Generar + Copiar */}
          <div>
            <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1.5">
              Clave Secreta (`Authorization: Bearer EXTERNAL_API_KEY`)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <input
                  type={showExtApiKey ? 'text' : 'password'}
                  value={extApiKey}
                  onChange={(e) => setExtApiKey(e.target.value)}
                  placeholder="ap_live_... (o usa EXTERNAL_API_KEY en Vercel)"
                  className="w-full px-3 py-2 pr-9 rounded-xl text-xs glass border border-[var(--border)] focus:border-cyan-500/60 focus:outline-none font-mono text-white placeholder:text-slate-600"
                />
                <button
                  type="button"
                  onClick={() => setShowExtApiKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white"
                >
                  {showExtApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  const freshKey = generateExternalApiKey();
                  setExtApiKey(freshKey);
                  setShowExtApiKey(true);
                }}
                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-200 text-xs font-semibold transition-all shrink-0 cursor-pointer"
              >
                <KeyRound size={13} />
                <span>{extApiKey ? 'Rotar Clave' : 'Generar Clave'}</span>
              </button>

              <button
                type="button"
                disabled={!extApiKey}
                onClick={() => {
                  if (!extApiKey) return;
                  navigator.clipboard.writeText(extApiKey);
                  setCopiedExtApiKey(true);
                  setTimeout(() => setCopiedExtApiKey(false), 2500);
                }}
                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-zinc-200 text-xs font-semibold transition-all disabled:opacity-40 shrink-0 cursor-pointer"
              >
                {copiedExtApiKey ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                <span>{copiedExtApiKey ? 'Copiada' : 'Copiar'}</span>
              </button>
            </div>
            {currentOrigin && (
              <p className="text-[10px] text-zinc-400 font-mono mt-1.5 break-all">
                Endpoints: <b>GET</b> {currentOrigin}/api/external/publications · <b>POST</b> .../publications/[id]/claim · <b>POST</b> .../publications/[id]/status · <b>GET</b> .../accounts
              </p>
            )}
          </div>

          {/* Parámetros de Bloqueo, Reintentos y Convivencia Telegram */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10">
              <label className="text-xs font-bold text-cyan-300 block mb-1">
                Máximo de Reintentos (`max_retries`)
              </label>
              <input
                type="number"
                min="1"
                max="10"
                value={extMaxRetries}
                onChange={(e) => setExtMaxRetries(Math.max(1, Math.min(10, Number(e.target.value) || 3)))}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-[#121111] border border-white/15 font-mono text-white"
              />
              <p className="text-[10px] text-zinc-400 mt-1">
                Por defecto: <b>3 intentos</b> antes de marcar `ERROR_DE_RED` y alertar a Telegram.
              </p>
            </div>

            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10">
              <label className="text-xs font-bold text-orange-300 block mb-1">
                Tiempo Bloqueo Claim (Minutos)
              </label>
              <input
                type="number"
                min="1"
                max="120"
                value={extClaimTtl}
                onChange={(e) => setExtClaimTtl(Math.max(1, Math.min(120, Number(e.target.value) || 15)))}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-[#121111] border border-white/15 font-mono text-white"
              />
              <p className="text-[10px] text-zinc-400 mt-1">
                Por defecto: <b>15 min</b>. Si el bot se cierra a mitad, expira y permite reintento.
              </p>
            </div>

            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10 space-y-2">
              <label className="flex items-center gap-2 text-xs font-bold text-amber-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={extSilenceTelegram}
                  onChange={(e) => setExtSilenceTelegram(e.target.checked)}
                  className="accent-amber-500 rounded"
                />
                <span>Silenciar aviso Telegram si el bot vive</span>
              </label>
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-zinc-400">Gracia:</span>
                <input
                  type="number"
                  min="5"
                  max="180"
                  value={extGraceMinutes}
                  onChange={(e) => setExtGraceMinutes(Math.max(5, Math.min(180, Number(e.target.value) || 20)))}
                  className="w-16 px-2 py-1 rounded bg-[#121111] border border-white/15 font-mono text-xs text-white"
                />
                <span className="text-[10px] text-zinc-400">min</span>
              </div>
            </div>
          </div>

          {/* Carpeta base local predeterminada para autocompletar ruta exacta al arrastrar */}
          <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10 space-y-1.5">
            <label className="text-xs font-semibold text-zinc-200 block">
              Carpeta base local predeterminada (`default_local_folder`)
            </label>
            <input
              type="text"
              value={extDefaultLocalFolder}
              onChange={(e) => setExtDefaultLocalFolder(e.target.value)}
              placeholder="Ej: C:\Videos\TikTok"
              className="w-full px-3 py-2 rounded-lg text-xs bg-[#121111] border border-white/15 focus:border-cyan-500/60 focus:outline-none font-mono text-white placeholder:text-slate-600"
            />
            <p className="text-[10px] text-zinc-400">
              Al arrastrar o seleccionar un video en el calendario, la app combinará esta carpeta con el archivo para guardar la ruta local exacta (ej. `C:\Videos\TikTok\clip_042.mp4`) en lugar de solo el nombre.
            </p>
          </div>

          {/* Plataformas gestionadas por el bot externo */}
          <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10">
            <p className="text-xs font-semibold text-zinc-200 mb-2">
              Redes gestionadas por el Bot Externo (para silencio selectivo de Telegram):
            </p>
            <div className="flex flex-wrap gap-3">
              {(['tiktok', 'instagram', 'facebook'] as const).map((plat) => {
                const checked = extManagedPlatforms.includes(plat);
                return (
                  <label
                    key={plat}
                    className="flex items-center gap-1.5 text-xs text-zinc-300 cursor-pointer bg-black/30 px-2.5 py-1.5 rounded-lg border border-white/10"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setExtManagedPlatforms((prev) => Array.from(new Set([...prev, plat])));
                        } else {
                          setExtManagedPlatforms((prev) => prev.filter((p) => p !== plat));
                        }
                      }}
                      className="accent-cyan-500 rounded"
                    />
                    <span className="capitalize font-medium">{plat}</span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Últimos eventos / Logs del Bot Externo */}
          {extLogs.events.length > 0 && (
            <div className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-zinc-200">
                  Actividad Reciente del Bot ({extLogs.events.length} eventos)
                </span>
                <button
                  type="button"
                  onClick={() => loadExternalApiLogs().then(setExtLogs).catch(() => {})}
                  className="text-[10px] text-cyan-300 hover:text-cyan-200 flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw size={10} /> Actualizar
                </button>
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1 pr-1 font-mono text-[10px]">
                {extLogs.events.slice(0, 12).map((ev, idx) => (
                  <div
                    key={`${ev.timestamp}-${idx}`}
                    className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-white/[0.02] border border-white/5"
                  >
                    <span className="truncate text-zinc-300">
                      <b className={ev.status === 'error' ? 'text-red-400' : ev.status === 'conflict' ? 'text-amber-300' : 'text-cyan-300'}>
                        [{ev.action}]
                      </b>{' '}
                      {ev.publicacion_id ? `#${ev.publicacion_id} · ` : ''}
                      {ev.file_source ? `(${ev.file_source}) · ` : ''}
                      {ev.detail || ev.status}
                    </span>
                    <span className="text-zinc-500 shrink-0">
                      {new Date(ev.timestamp).toLocaleTimeString('es-VE')}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Acciones Guardar y Probar Ping */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={savingExtApi}
              onClick={async () => {
                setSavingExtApi(true);
                setExtApiFeedback(null);
                try {
                  await saveExternalApiConfig({
                    enabled: extEnabled,
                    api_key: extApiKey.trim(),
                    max_retries: extMaxRetries,
                    claim_ttl_minutes: extClaimTtl,
                    silence_telegram_when_active: extSilenceTelegram,
                    telegram_grace_minutes: extGraceMinutes,
                    managed_platforms: extManagedPlatforms,
                    default_local_folder: extDefaultLocalFolder.trim(),
                  });
                  if (typeof window !== 'undefined') {
                    localStorage.setItem('autopublish_default_local_folder', extDefaultLocalFolder.trim());
                  }
                  setExtApiFeedback({
                    success: true,
                    msg: '✅ Configuración de API Externa guardada en Supabase.',
                  });
                } catch (err: any) {
                  setExtApiFeedback({
                    success: false,
                    msg: `Error al guardar: ${err?.message || 'Fallo inesperado'}`,
                  });
                } finally {
                  setSavingExtApi(false);
                }
              }}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl border border-cyan-500/35 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/10 transition-all disabled:opacity-50 cursor-pointer"
            >
              {savingExtApi ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
              <span>Guardar Configuración API Externa</span>
            </button>

            <button
              type="button"
              disabled={testingExtApi || !extApiKey.trim()}
              onClick={async () => {
                setTestingExtApi(true);
                setExtApiFeedback(null);
                try {
                  await saveExternalApiConfig({
                    enabled: extEnabled,
                    api_key: extApiKey.trim(),
                    max_retries: extMaxRetries,
                    claim_ttl_minutes: extClaimTtl,
                    silence_telegram_when_active: extSilenceTelegram,
                    telegram_grace_minutes: extGraceMinutes,
                    managed_platforms: extManagedPlatforms,
                    default_local_folder: extDefaultLocalFolder.trim(),
                  });
                  if (typeof window !== 'undefined') {
                    localStorage.setItem('autopublish_default_local_folder', extDefaultLocalFolder.trim());
                  }

                  const res = await fetch('/api/external/ping?worker_id=panel-integraciones&verbose=true', {
                    headers: {
                      Authorization: `Bearer ${extApiKey.trim()}`,
                    },
                  });
                  const data = await res.json();
                  const freshLogs = await loadExternalApiLogs();
                  setExtLogs(freshLogs);

                  if (res.ok && data.ok) {
                    setExtApiFeedback({
                      success: true,
                      msg: `✅ Ping autenticado correctamente (${data.service} · hora servidor ${data.server_time_utc}).`,
                    });
                  } else {
                    setExtApiFeedback({
                      success: false,
                      msg: `⚠️ Respuesta HTTP ${res.status}: ${data.error || 'Error de autenticación'}`,
                    });
                  }
                } catch (err: any) {
                  setExtApiFeedback({
                    success: false,
                    msg: `Error probando /api/external/ping: ${err?.message || 'Error de red'}`,
                  });
                } finally {
                  setTestingExtApi(false);
                }
              }}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/30 text-xs font-bold transition-all disabled:opacity-50 cursor-pointer"
            >
              {testingExtApi ? <Loader2 size={12} className="animate-spin" /> : <Zap size={12} />}
              <span>Probar Ping (/api/external/ping)</span>
            </button>
          </div>

          {extApiFeedback && (
            <div
              className={`p-2.5 rounded-xl border text-xs ${
                extApiFeedback.success
                  ? 'bg-cyan-500/10 border-cyan-500/20 text-cyan-200'
                  : 'bg-red-500/10 border-red-500/20 text-red-300'
              }`}
            >
              {extApiFeedback.msg}
            </div>
          )}
        </div>
      </GlassCard>
    </motion.div>
  );
}
