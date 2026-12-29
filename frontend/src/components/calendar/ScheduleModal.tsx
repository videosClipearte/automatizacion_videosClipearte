'use client';
// src/components/calendar/ScheduleModal.tsx
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  Upload,
  Calendar,
  Clock,
  RefreshCw,
  FileVideo,
  Sparkles,
  CheckCircle2,
  HardDrive,
  KeyRound,
  AlertCircle,
  Loader2,
  Check,
  ExternalLink,
  FileText,
  Send,
  Globe,
  Play,
  ShieldAlert,
  ShieldCheck,
  AlertTriangle,
  Trash2,
  Image as ImageIcon,
} from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { useDropzone } from 'react-dropzone';
import { useAppStore, type Video } from '@/store/useAppStore';
import { stripDescriptionTags } from '@/lib/services/telegramService';
import { cn } from '@/lib/utils';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';

import { generateWithGemini, generateDescriptionFromAudio, generateDescriptionFromVideo, assembleDescriptionWithCampaignHashtags, ExtractedSubtitlesJson } from '@/lib/services/geminiService';
import { extractAudioFromVideo, VideoAudioPayload } from '@/lib/services/videoAudioExtractorService';
import { getCachedConfig, loadAppConfig, computeAutoScheduleSlotTime, type AutoScheduleSlotResult } from '@/lib/services/appConfigService';
import { AutoResizeTextarea } from '@/components/ui/AutoResizeTextarea';
import {
  getGoogleDriveToken,
  requestGoogleDriveOAuthToken,
  startBackgroundDriveUpload,
  isVideoFile,
  isImageFile,
} from '@/lib/services/driveService';
import { createNotification } from '@/lib/services/notificationService';
import { DatePicker } from '@/components/ui/DatePicker';
import { TimePicker } from '@/components/ui/TimePicker';
import { extractBestLocalPathFromFile } from '@/lib/external/externalPublicationMapper';
import { loadExternalApiConfig, saveExternalApiConfig } from '@/lib/external/externalApiState';

// Helpers para normalización y tokens (Verificador Anti-Duplicados)
function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Quitar tildes
    .replace(/[^\w\s]/gi, ' ')        // Quitar signos
    .trim();
}

function getTokens(text: string): string[] {
  const stopwords = new Set([
    'para', 'este', 'esta', 'esto', 'como', 'que', 'los', 'las', 'del',
    'con', 'una', 'uno', 'por', 'son', 'sus', 'pero', 'todo', 'cada',
    'the', 'and', 'for', 'are', 'with', 'this', 'from', 'your', 'un', 'el', 'la', 'de', 'en', 'a', 'shorts'
  ]);
  return normalizeText(text)
    .split(/\s+/)
    .filter(w => w.length > 2 && !stopwords.has(w));
}

function cleanTitleForComparison(text: string): string {
  return normalizeText(text)
    .replace(/\bshorts\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Helper de icono de plataforma social
function getPlatformIcon(platform?: string) {
  switch (platform?.toLowerCase()) {
    case 'instagram': return <Globe size={13} className="text-pink-400" />;
    case 'tiktok':    return <Send  size={13} className="text-cyan-400" />;
    case 'youtube':   return <Play  size={13} className="text-red-400" />;
    default:          return <Globe size={13} className="text-blue-400" />;
  }
}

const schema = z.object({
  cuenta_id: z.string().min(1, 'Selecciona una cuenta de publicación'),
  campana_id: z.string().min(1, 'Selecciona una campaña'),
  descripcion: z.string().min(5, 'Mínimo 5 caracteres para la descripción'),
  fecha: z.string().min(1, 'Selecciona una fecha válida'),
  hora: z.string().min(1, 'Selecciona una hora'),
  auto_reprogramacion: z.boolean(),
});

type FormData = z.infer<typeof schema>;

function ScheduleModalDialog() {
  const closeScheduleModal = useAppStore((s) => s.closeScheduleModal);
  const scheduleModalDate = useAppStore((s) => s.scheduleModalDate);
  const scheduleModalFile = useAppStore((s) => s.scheduleModalFile);
  const selectedAccountId = useAppStore((s) => s.selectedAccountId);
  const accounts = useAppStore((s) => s.accounts);
  const campaigns = useAppStore((s) => s.campaigns);
  const videos = useAppStore((s) => s.videos);
  const addVideo = useAppStore((s) => s.addVideo);
  const updateVideo = useAppStore((s) => s.updateVideo);
  const setDriveUploadCompressing = useAppStore((s) => s.setDriveUploadCompressing);
  const setDriveUploadProgress = useAppStore((s) => s.setDriveUploadProgress);
  const setDriveUploadComplete = useAppStore((s) => s.setDriveUploadComplete);
  const setDriveUploadError = useAppStore((s) => s.setDriveUploadError);

  const [videoFile, setVideoFile] = useState<File | null>(scheduleModalFile);
  const [videoTitle, setVideoTitle] = useState<string>(
    scheduleModalFile ? scheduleModalFile.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ').trim() : ''
  );
  const [shortTitle, setShortTitle] = useState<string>('');
  // Optimización CPU (Problema 2): Debounce de 400ms sobre el nombre del archivo para no recalcular similitud con cada tecla
  const [debouncedVideoTitle, setDebouncedVideoTitle] = useState<string>(videoTitle);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedVideoTitle(videoTitle);
    }, 400);
    return () => clearTimeout(handler);
  }, [videoTitle]);
  const [generatingAI, setGeneratingAI] = useState(false);
  const [aiFeedback, setAiFeedback] = useState<string | null>(null);
  const [extractedAudio, setExtractedAudio] = useState<VideoAudioPayload | null>(null);
  const [extractingAudio, setExtractingAudio] = useState(false);
  const [extractedSubtitles, setExtractedSubtitles] = useState<ExtractedSubtitlesJson | null>(null);
  const [showSubtitlesJson, setShowSubtitlesJson] = useState(false);

  const [isScheduling, setIsScheduling] = useState(false);
  const isSchedulingRef = useRef(false);

  // Google Drive state
  const [driveToken, setDriveToken] = useState<string | null>(null);
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [uploadingDrive, setUploadingDrive] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [driveSuccessUrl, setDriveSuccessUrl] = useState<string | null>(null);
  const [manualDriveUrl, setManualDriveUrl] = useState('');
  const [localFilePath, setLocalFilePath] = useState('');
  const [defaultLocalFolder, setDefaultLocalFolder] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return localStorage.getItem('autopublish_default_local_folder') || '';
  });
  const defaultLocalFolderRef = useRef(defaultLocalFolder);
  defaultLocalFolderRef.current = defaultLocalFolder;

  // Confirmación al cerrar si hay video listo para subir a Drive
  const [showConfirmDiscard, setShowConfirmDiscard] = useState(false);

  const handleAttemptClose = useCallback(() => {
    if (videoFile) {
      setShowConfirmDiscard(true);
    } else {
      closeScheduleModal();
    }
  }, [videoFile, closeScheduleModal]);

  const handleForceDiscardAndClose = useCallback(() => {
    setShowConfirmDiscard(false);
    setVideoFile(null);
    setThumbnailFile(null);
    setThumbnailPreview(null);
    setVideoTitle('');
    setShortTitle('');
    setDebouncedVideoTitle('');
    setManualDriveUrl('');
    setLocalFilePath('');
    setDriveSuccessUrl(null);
    setDriveError(null);
    closeScheduleModal();
  }, [closeScheduleModal]);

  // Interceptar tecla Escape para confirmación (se limpia automáticamente al desmontar el modal)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showConfirmDiscard) {
          setShowConfirmDiscard(false);
        } else {
          handleAttemptClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showConfirmDiscard, handleAttemptClose]);

  // Thumbnail state (especialmente para YouTube)
  // Optimización CPU/Memoria (Problema 1): Solo usar objectUrl para previsualización local, sin Base64
  const [thumbnailFile, setThumbnailFile] = useState<File | null>(null);
  const [thumbnailPreview, setThumbnailPreview] = useState<string | null>(null);

  const handleThumbnailChange = useCallback((file: File | null) => {
    if (!file) {
      setThumbnailFile(null);
      setThumbnailPreview(null);
      return;
    }
    setThumbnailFile(file);
    const objectUrl = URL.createObjectURL(file);
    setThumbnailPreview(objectUrl);
  }, []);

  useEffect(() => {
    return () => {
      if (thumbnailPreview) URL.revokeObjectURL(thumbnailPreview);
    };
  }, [thumbnailPreview]);

  // Sincronizar fecha y hora con el horario automático configurado (o la hora explícita de vista Día)
  const hasUserEditedTimeRef = useRef(false);
  const isExplicitHourRef = useRef(
    Boolean(
      scheduleModalDate &&
        !(scheduleModalDate.getHours() === 0 && scheduleModalDate.getMinutes() === 0)
    )
  );
  const [slotConfig, setSlotConfig] = useState<{
    enabled: boolean;
    firstHour: string;
    intervalHours: number;
  }>(() => {
    const cached = getCachedConfig();
    return {
      enabled: cached.auto_schedule_slots_enabled ?? true,
      firstHour: cached.auto_schedule_first_hour || '10:00',
      intervalHours: Math.max(1, Number(cached.auto_schedule_interval_hours) || 5),
    };
  });
  const [autoSlotInfo, setAutoSlotInfo] = useState<AutoScheduleSlotResult | null>(null);

  useEffect(() => {
    let active = true;
    loadAppConfig().then((cfg) => {
      if (!active) return;
      setSlotConfig({
        enabled: cfg.auto_schedule_slots_enabled ?? true,
        firstHour: cfg.auto_schedule_first_hour || '10:00',
        intervalHours: Math.max(1, Number(cfg.auto_schedule_interval_hours) || 5),
      });
    });
    loadExternalApiConfig()
      .then((extCfg) => {
        if (!active) return;
        const folder = (extCfg.default_local_folder || '').trim();
        if (folder) {
          setDefaultLocalFolder(folder);
          defaultLocalFolderRef.current = folder;
          if (typeof window !== 'undefined') {
            localStorage.setItem('autopublish_default_local_folder', folder);
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const getDeviceScheduleTime = useCallback((date?: Date | null): { fecha: string; hora: string } => {
    const now = new Date();
    const fecha = date ? format(date, 'yyyy-MM-dd') : format(now, 'yyyy-MM-dd');
    const isMidnight = !date || (date.getHours() === 0 && date.getMinutes() === 0);

    if (!isMidnight && date) {
      return { fecha, hora: format(date, 'HH:mm') };
    }

    if (slotConfig.enabled) {
      const slot = computeAutoScheduleSlotTime({
        targetDateStr: fecha,
        videos,
        accountId: selectedAccountId && selectedAccountId !== 'ALL' ? selectedAccountId : undefined,
        accounts,
        firstHour: slotConfig.firstHour,
        intervalHours: slotConfig.intervalHours,
      });
      return { fecha, hora: slot.time };
    }

    return { fecha, hora: format(now, 'HH:mm') };
  }, [slotConfig, videos, selectedAccountId, accounts]);

  // Buscar campaña vinculada a la cuenta activa del filtro
  const defaultMatchingCampaign = useMemo(() => {
    if (!selectedAccountId || selectedAccountId === 'ALL') return null;
    return (
      campaigns.find(
        (c) => c.activo && Array.isArray(c.cuentas_ids) && c.cuentas_ids.includes(selectedAccountId)
      ) ||
      campaigns.find(
        (c) => Array.isArray(c.cuentas_ids) && c.cuentas_ids.includes(selectedAccountId)
      ) ||
      null
    );
  }, [selectedAccountId, campaigns]);

  const initialDateTime = getDeviceScheduleTime(scheduleModalDate);
  const initialCleanName = scheduleModalFile
    ? scheduleModalFile.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ').trim()
    : '';
  const initialDescription = initialCleanName
    ? `🎬 ${initialCleanName} - Descubre esta nueva publicación creada para nuestra comunidad. ¡Comenta y comparte! 🔥 #viral #contenido #trending`
    : '';

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      fecha: initialDateTime.fecha,
      hora: initialDateTime.hora,
      cuenta_id: selectedAccountId && selectedAccountId !== 'ALL' ? selectedAccountId : '',
      campana_id: defaultMatchingCampaign ? defaultMatchingCampaign.id : '',
      auto_reprogramacion: false,
      descripcion: initialDescription,
    },
  });

  const selectedCuentaId = watch('cuenta_id');
  const selectedCampanaId = watch('campana_id');
  const watchedFecha = watch('fecha');

  // Recalcular automáticamente la hora cuando cambia la fecha, cuenta o configuración de intervalos
  useEffect(() => {
    if (!slotConfig.enabled || hasUserEditedTimeRef.current || isExplicitHourRef.current) {
      if (!slotConfig.enabled) setAutoSlotInfo(null);
      return;
    }
    if (!watchedFecha) return;

    const slot = computeAutoScheduleSlotTime({
      targetDateStr: watchedFecha,
      videos,
      accountId: selectedCuentaId || undefined,
      accounts,
      firstHour: slotConfig.firstHour,
      intervalHours: slotConfig.intervalHours,
    });
    setValue('hora', slot.time, { shouldValidate: true });
    setAutoSlotInfo(slot);
  }, [watchedFecha, selectedCuentaId, slotConfig, videos, accounts, setValue]);

  const selectedAccount = useMemo(() => {
    return accounts.find((a) => a.id === selectedCuentaId);
  }, [accounts, selectedCuentaId]);

  const isYouTube = selectedAccount?.plataforma?.toLowerCase() === 'youtube';

  // Campaña seleccionada para filtrar cuentas disponibles
  const selectedCampaignForFilter = useMemo(() => {
    return campaigns.find((c) => c.id === selectedCampanaId);
  }, [campaigns, selectedCampanaId]);

  // Si hay campaña seleccionada, solo mostrar cuentas enlazadas a esa campaña; si no, mostrar todas las activas
  const filteredAccounts = useMemo(() => {
    if (!selectedCampanaId || !selectedCampaignForFilter) {
      return accounts.filter((a) => a.activo);
    }
    const campAccountIds = Array.isArray(selectedCampaignForFilter.cuentas_ids)
      ? selectedCampaignForFilter.cuentas_ids
      : [];
    return accounts.filter(
      (a) =>
        a.activo &&
        (campAccountIds.includes(a.id) ||
         campAccountIds.includes(a.username) ||
         campAccountIds.includes(`@${a.username}`))
    );
  }, [accounts, selectedCampanaId, selectedCampaignForFilter]);

  // Si cambia la campaña y la cuenta seleccionada no pertenece a la nueva campaña, resetear cuenta_id
  useEffect(() => {
    if (!selectedCampanaId || !selectedCampaignForFilter) return;
    const campAccountIds = Array.isArray(selectedCampaignForFilter.cuentas_ids)
      ? selectedCampaignForFilter.cuentas_ids
      : [];
    if (selectedCuentaId) {
      const isAccountInCamp = accounts.some(
        (a) =>
          a.id === selectedCuentaId &&
          (campAccountIds.includes(a.id) ||
           campAccountIds.includes(a.username) ||
           campAccountIds.includes(`@${a.username}`))
      );
      if (!isAccountInCamp) {
        setValue('cuenta_id', '');
      }
    }
  }, [selectedCampanaId, selectedCampaignForFilter, accounts, selectedCuentaId, setValue]);

  // Cargar token existente de Google Drive y preseleccionar cuenta/campaña/hora al abrir modal (solo se ejecuta 1 vez al montar)
  useEffect(() => {
    setShowConfirmDiscard(false);
    setDriveToken(getGoogleDriveToken());
    setDriveError(null);
    setDriveSuccessUrl(null);
    setUploadProgress(0);
    setLocalFilePath('');
    setThumbnailFile(null);
    setThumbnailPreview(null);

    // 1. Sincronizar fecha y hora con el dispositivo
    const { fecha, hora } = getDeviceScheduleTime(scheduleModalDate);
    setValue('fecha', fecha);
    setValue('hora', hora);

    // 2. Preseleccionar automáticamente cuenta y campaña del filtro del calendario
    if (selectedAccountId && selectedAccountId !== 'ALL') {
      const matchingAccount = accounts.find((a) => a.id === selectedAccountId);
      if (matchingAccount) {
        setValue('cuenta_id', matchingAccount.id);

        const matchingCamp =
          campaigns.find(
            (c) => c.activo && Array.isArray(c.cuentas_ids) && c.cuentas_ids.includes(matchingAccount.id)
          ) ||
          campaigns.find(
            (c) => Array.isArray(c.cuentas_ids) && c.cuentas_ids.includes(matchingAccount.id)
          );

        if (matchingCamp) {
          setValue('campana_id', matchingCamp.id);
        }
      }
    }

    if (scheduleModalFile) {
      setVideoFile(scheduleModalFile);
      const cleanName = scheduleModalFile.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ').trim();
      setVideoTitle(cleanName);
      setShortTitle('');
      setDebouncedVideoTitle(cleanName);
      const detectedPath = extractBestLocalPathFromFile(
        scheduleModalFile as File & { path?: string },
        defaultLocalFolderRef.current
      );
      setLocalFilePath(detectedPath.value);
      setValue(
        'descripcion',
        `Descubre esta nueva publicación creada para nuestra comunidad. ¡Comenta y comparte! 🔥 #viral #contenido #trending`
      );
    } else {
      setVideoFile(null);
      setVideoTitle('');
      setShortTitle('');
      setDebouncedVideoTitle('');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Si se selecciona otro video desde el Analizador de Carpeta Local con el modal ya abierto, sincronizarlo al instante
  useEffect(() => {
    if (scheduleModalFile && scheduleModalFile !== videoFile) {
      setVideoFile(scheduleModalFile);
      setDriveSuccessUrl(null);
      setDriveError(null);
      const cleanName = scheduleModalFile.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ').trim();
      setVideoTitle(cleanName);
      setShortTitle('');
      setDebouncedVideoTitle(cleanName);
      const detectedPath = extractBestLocalPathFromFile(
        scheduleModalFile as File & { path?: string },
        defaultLocalFolderRef.current
      );
      setLocalFilePath(detectedPath.value);
    }
  }, [scheduleModalFile]); // eslint-disable-line react-hooks/exhaustive-deps

  // Limpiar subtitulos y audio previo cuando cambia el video (extraccion bajo demanda al pulsar Generar IA)
  useEffect(() => {
    setExtractedSubtitles(null);
    setShowSubtitlesJson(false);
    setExtractedAudio(null);
    setExtractingAudio(false);
  }, [videoFile]);

  const onDrop = useCallback(
    (accepted: File[]) => {
      if (accepted[0]) {
        setVideoFile(accepted[0]);
        setDriveSuccessUrl(null);
        setDriveError(null);
        const cleanName = accepted[0].name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ').trim();
        // El nombre del archivo solo se pega en el input de Nombre del archivo del video, dejando vacío el Título del Short de YouTube
        setVideoTitle(cleanName);
        setDebouncedVideoTitle(cleanName);
        setShortTitle('');
        const detectedPath = extractBestLocalPathFromFile(
          accepted[0] as File & { path?: string },
          defaultLocalFolderRef.current
        );
        setLocalFilePath(detectedPath.value);
        setValue(
          'descripcion',
          `¡Nuevo video listo para romperla en redes! 🚀 #tendencia #viral #creadores`
        );
      }
    },
    [setValue]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: { 'video/*': [] },
    maxFiles: 1,
  });

  // Conectar con Google OAuth para autorizar subidas a Drive
  const handleConnectDrive = async () => {
    const cfg = getCachedConfig().drive_client_id ? getCachedConfig() : await loadAppConfig();
    const clientId = cfg.drive_client_id;
    if (!clientId) {
      setDriveError('Configura el Client ID de Google Drive en Settings → Integraciones.');
      return;
    }

    setConnectingDrive(true);
    setDriveError(null);
    const res = await requestGoogleDriveOAuthToken(clientId);
    setConnectingDrive(false);

    if (res.success && res.token) {
      setDriveToken(res.token);
    } else {
      const err = (res.error || '').toLowerCase();
      if (err.includes('origin') || err.includes('401') || err.includes('invalid_client')) {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        setDriveError(`⚠️ Google bloqueó el origen (Error 401 no registered origin). Agrega "${origin}" en Google Cloud Console → Credenciales → Orígenes de JavaScript autorizados. O puedes ingresar el enlace de Drive directamente abajo.`);
      } else {
        setDriveError(res.error || 'Error al autorizar con Google Drive.');
      }
    }
  };

  // Generación de descripción con Gemini usando reglas estrictas de campaña y plataforma
  const handleGenerateAI = async () => {
    setGeneratingAI(true);
    setAiFeedback(null);

    const selectedAccount = accounts.find((a) => a.id === selectedCuentaId);
    const selectedCampaign = campaigns.find((c) => c.id === selectedCampanaId);

    // ── Validación obligatoria: cuenta y campaña deben estar seleccionadas ──
    if (!selectedAccount) {
      setAiFeedback('⚠️ Selecciona una cuenta de red social antes de generar la descripción.');
      setGeneratingAI(false);
      return;
    }
    if (!selectedCampaign) {
      setAiFeedback('⚠️ Selecciona una campaña antes de generar la descripción. Las reglas de la campaña son necesarias para crear un copy correcto.');
      setGeneratingAI(false);
      return;
    }

    const platform = selectedAccount.plataforma || 'instagram';
    const effectiveTitle = (videoTitle.trim() || videoFile?.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ') || shortTitle.trim() || 'Nuevo video').trim();

    const platformInstructions: Record<string, string> = {
      tiktok:
        'Estilo TikTok: Gancho explosivo en las primeras 5 palabras, lenguaje dinámico y juvenil, llamada a comentar/seguir, 3-5 hashtags virales incluyendo #fyp #viral. Máximo 150 caracteres antes de hashtags.',
      instagram:
        'Estilo Instagram Reels: Estética cuidada, gancho visual, saltos de línea ordenados, llamada clara a la acción (guarda este reel o comparte con alguien), hashtags organizados al final.',
      facebook:
        'Estilo Facebook: Tono narrativo y cercano a la comunidad, invitando al debate o comentario, hashtags moderados (2-4).',
      youtube:
        'Estilo YouTube Shorts: Directo al grano con gancho de curiosidad, llamado a suscribirse al canal, e incluir #shorts al final.',
    };

    const targetRule = platformInstructions[platform] || platformInstructions.instagram;
    const networkCampaignRule = (selectedCampaign?.reglas_por_red as any)?.[platform] || '';
    const campaignRules = [
      selectedCampaign?.prompt_reglas_ia ? `Reglas de campaña: ${selectedCampaign.prompt_reglas_ia}` : '',
      networkCampaignRule ? `Directriz de la campaña para ${platform.toUpperCase()}: ${networkCampaignRule}` : '',
    ]
      .filter(Boolean)
      .join('\n') || 'Genera un copy atractivo con emojis y llamados a la acción.';

    const hashtags = selectedCampaign?.hashtags_base || '';

    // Cargar credenciales y modelo configurado en tiempo real desde Supabase (priorizando gemini-flash-lite-latest)
    const cfg = await loadAppConfig();

    const apiKey = cfg.gemini_api_key;
    const model = (cfg.gemini_model && !cfg.gemini_model.includes('1.5') && !cfg.gemini_model.includes('2.0') && !cfg.gemini_model.includes('3.8'))
      ? cfg.gemini_model
      : 'gemini-flash-lite-latest';

    const systemPrompt = [
      `Eres un redactor experto en copywriting para redes sociales.`,
      `Tu objetivo MÁS IMPORTANTE es cumplir de forma estricta e innegociable con las REGLAS DE CAMPAÑA establecidas por el usuario.`,
      `Red Social: ${platform.toUpperCase()}.`,
      `Directrices de plataforma: ${targetRule}`,
      ``,
      `🚨 REGLAS OBLIGATORIAS DE LA CAMPAÑA:`,
      campaignRules,
      ``,
      hashtags
        ? `REGLA DE HASHTAGS: NO escribas los hashtags obligatorios de campaña (${hashtags}), porque la aplicación los pegará automáticamente primero que los tuyos. Al final en una línea aparte, sugiere solo 2-4 hashtags adicionales relevantes decididos por ti.`
        : `Al final de la descripción, sugiere de 2 a 4 hashtags relevantes decididos por ti.`,
    ].join('\n');

    const userPrompt = isYouTube
      ? [
          `Vas a programar un video Short en YOUTUBE (referencia del video: "${effectiveTitle}").`,
          ``,
          `1. Crea un TÍTULO PARA EL SHORT DE YOUTUBE (TITULO_SHORT) con las características de un título exitoso de YouTube Shorts (gancho de curiosidad o impacto en las primeras palabras, directo, llamativo, optimizado para CTR y retención, máximo 80 caracteres) y directamente relacionado con la temática del video ("${effectiveTitle}") y la campaña.`,
          `2. Crea la DESCRIPCIÓN para publicar en YOUTUBE SHORTS cumpliendo estrictamente las reglas de la campaña.`,
          ``,
          `🚨 OBLIGATORIO: Debes aplicar estrictamente cada una de estas reglas de campaña:`,
          campaignRules,
          ``,
          hashtags
            ? `Hashtags: NO incluyas los hashtags de campaña (${hashtags}); la app los pegará automáticamente primero. Agrega al final solo 2-3 hashtags decididos por ti (ej. #shorts).`
            : `Agrega al final 2-3 hashtags relevantes decididos por ti (ej. #shorts).`,
          ``,
          `FORMATO DE SALIDA OBLIGATORIO (respeta exactamente estas dos secciones y nunca dejes la descripción vacía):`,
          `TITULO_SHORT: [Escribe aquí únicamente el título para el Short de YouTube, sin comillas]`,
          `---DESCRIPCION---`,
          `[Escribe aquí únicamente el texto final de la descripción listo para copiar y publicar, sin encabezados, con emojis y tus 2-3 hashtags al final]`,
        ].join('\n')
      : [
          `Crea la descripción para publicar en ${platform.toUpperCase()} del video: "${effectiveTitle}".`,
          ``,
          `🚨 OBLIGATORIO: Debes aplicar estrictamente cada una de estas reglas de campaña:`,
          campaignRules,
          ``,
          hashtags
            ? `Hashtags: NO escribas los hashtags obligatorios de campaña (${hashtags}), la aplicación los pegará automáticamente al inicio de la línea de hashtags. Al final de tu respuesta, escribe únicamente de 2 a 4 hashtags adicionales decididos por ti.`
            : `Al final agrega de 2 a 4 hashtags relevantes decididos por ti.`,
          ``,
          `FORMATO DE SALIDA:`,
          `- Genera ÚNICAMENTE el texto final listo para copiar y publicar (nunca vacío).`,
          `- No agregues introducciones, comentarios, comillas ni encabezados como "Copy:".`,
          `- NUNCA agregues el nombre del archivo ni el título técnico del archivo como encabezado ni en la primera línea.`,
          `- Incluye emojis adecuados y al final únicamente tus hashtags sugeridos.`,
        ].join('\n');

    if (!apiKey) {
      // Fallback si no hay clave API configurada
      setAiFeedback('⚠️ Configura tu Gemini API Key en Settings → Integraciones para redacción con IA.');
      let fallbackBody = '';
      if (platform === 'tiktok') {
        fallbackBody = `🔥 Descubre este contenido imperdible. ${campaignRules.slice(0, 80)} ¿Qué opinas? 👇\n#fyp #viral`;
      } else if (platform === 'youtube') {
        fallbackBody = `⚡ Contenido exclusivo en formato corto. ${campaignRules.slice(0, 80)} ¡Suscríbete al canal!\n#shorts`;
        const fallbackYtTitle = `¡No creerás esto sobre ${effectiveTitle}! 🔥`.slice(0, 85);
        setShortTitle(fallbackYtTitle);
      } else if (platform === 'facebook') {
        fallbackBody = `📢 ¡Hola a todos! Les compartimos nuestro nuevo video. ${campaignRules.slice(0, 90)} Déjanos tu opinión 👇\n#reels #comunidad`;
      } else {
        fallbackBody = `✨ Nuevo contenido para nuestra comunidad ✨\n\n${campaignRules.slice(0, 90)}\n\nGuarda este Reel y compártelo 📌🔥\n#reels #viral`;
      }
      setValue('descripcion', assembleDescriptionWithCampaignHashtags(fallbackBody, hashtags, platform));
      setGeneratingAI(false);
      return;
    }

    try {
      // ── Optimización CPU (Punto 3): Extraer audio estrictamente bajo demanda al solicitar IA ──
      let audioPayload = extractedAudio;
      if (videoFile && !audioPayload) {
        setExtractingAudio(true);
        setAiFeedback('🎙️ Escuchando audio del video para redactar copy...');
        try {
          audioPayload = await extractAudioFromVideo(videoFile, 5);
          setExtractedAudio(audioPayload);
        } catch (e) {
          console.warn('[ScheduleModal] Extracción de audio bajo demanda omitida:', e);
        } finally {
          setExtractingAudio(false);
        }
      }

      let res: any = null;
      let attempt = 0;
      const maxAttempts = 3;

      while (attempt < maxAttempts) {
        attempt++;
        if (attempt > 1) {
          setAiFeedback(`🔄 Reintentando automáticamente con ${model} (intento ${attempt} de ${maxAttempts})...`);
          await new Promise((r) => setTimeout(r, 1500 * (attempt - 1)));
        }

        try {
          if (audioPayload) {
            setAiFeedback(attempt > 1
              ? `🔄 Reintentando audio y descripción con ${model} (${attempt}/${maxAttempts})...`
              : isYouTube
              ? `🎙️ Analizando video y creando título de Short + descripción con ${model}...`
              : `🎙️ Extrayendo subtítulos y generando descripción con ${model}...`);
            res = await generateDescriptionFromAudio(
              apiKey,
              model,
              audioPayload.audioBase64,
              audioPayload.mimeType,
              effectiveTitle,
              campaignRules,
              platform,
              hashtags,
              systemPrompt,
              cfg.gemini_temperature ?? 0.7
            );
          } else {
            setAiFeedback(attempt > 1
              ? `🔄 Reintentando generación de copy con ${model} (${attempt}/${maxAttempts})...`
              : isYouTube
              ? `🤖 Creando título para el Short de YouTube y descripción con ${model}...`
              : `🤖 Generando copy con ${model}...`);
            res = await generateWithGemini(
              apiKey,
              model,
              userPrompt,
              systemPrompt,
              cfg.gemini_temperature ?? 0.7
            );
          }

          if (res?.success && res?.text?.trim()) {
            break;
          }

          if (res?.error && (res.error.toLowerCase().includes('invalida') || res.error.toLowerCase().includes('obligatoria'))) {
            break;
          }
        } catch (callErr) {
          console.warn(`[ScheduleModal] Error en intento ${attempt}:`, callErr);
          if (attempt >= maxAttempts) throw callErr;
        }
      }

      if (res?.success && res?.text?.trim()) {
        const finalDescription = assembleDescriptionWithCampaignHashtags(res.text, hashtags, platform);
        setValue('descripcion', finalDescription);
        if (isYouTube) {
          if (res.youtubeTitle) {
            setShortTitle(res.youtubeTitle.slice(0, 100));
          } else {
            // Fallback por si el modelo omitió el encabezado: extraer gancho inicial limpio de la descripción
            const firstLine = res.text
              .split('\n')
              .map((l: string) => l.replace(/#\S+/g, '').trim())
              .find((l: string) => l.length > 5);
            if (firstLine) {
              setShortTitle(firstLine.slice(0, 85).trim());
            }
          }
        }
        if (res.subtitlesJson) {
          setExtractedSubtitles(res.subtitlesJson);
        }
        const usedName = res.usedModel || model;
        if (isYouTube) {
          setAiFeedback(`✨ Título del Short de YouTube y descripción generados con ${usedName}.`);
        } else if (audioPayload) {
          setAiFeedback(`✨ Subtítulos extraídos y descripción generada con ${usedName}.`);
        } else {
          setAiFeedback(`✨ Descripción generada con éxito usando ${usedName}.`);
        }
      } else {
        setAiFeedback(`⚠️ ${res?.error || 'No se pudo generar con Gemini. Verifica tu API Key en Integraciones.'}`);
      }
    } catch (err: any) {
      console.error('[ScheduleModal] Error generando con IA:', err);
      setAiFeedback(`⚠️ Error al conectar con Gemini: ${err?.message || 'Error de conexión'}.`);
    } finally {
      setGeneratingAI(false);
      setExtractingAudio(false);
    }
  };

  const onSubmit = async (data: FormData) => {
    if (isSchedulingRef.current) return;
    isSchedulingRef.current = true;
    setIsScheduling(true);

    try {
      const programadoPara = new Date(`${data.fecha}T${data.hora}`);
      
      // 1. Nombre del archivo para identificar la publicación exclusivamente en la app
      const finalFileName = (videoTitle.trim() || videoFile?.name.replace(/\.[^/.]+$/, '') || (isYouTube ? 'Short sin título' : 'Video sin título')).replace(/[_-]/g, ' ');

      // 2. Título exclusivo para el video / Short en YouTube
      let cleanShortTitle = '';
      if (isYouTube) {
        cleanShortTitle = (shortTitle.trim() || finalFileName).trim();
        if (!/#shorts\b/i.test(cleanShortTitle)) {
          cleanShortTitle = `${cleanShortTitle} #Shorts`;
        }
        if (cleanShortTitle.length > 100) {
          cleanShortTitle = cleanShortTitle.slice(0, 92).trim() + ' #Shorts';
        }
      }

      // El título canónico del video para YouTube es cleanShortTitle, NUNCA el nombre del archivo
      const officialTitle = isYouTube ? cleanShortTitle : finalFileName;

      const newVideoId = `v-${Date.now()}`;
      const initialDriveUrl = manualDriveUrl.trim() || '#';

      // Guardar referencias de los archivos para la subida en segundo plano
      const fileToUpload = videoFile;
      const thumbToUpload = thumbnailFile;
      const needsDriveUpload = !!(fileToUpload && !manualDriveUrl.trim());

      let token = driveToken || getGoogleDriveToken();
      let folderId = '';

      if (needsDriveUpload) {
        let cfg = getCachedConfig();
        if (!cfg.drive_folder_id && !cfg.drive_client_id) {
          cfg = await loadAppConfig();
        }

        folderId = cfg.drive_folder_id || '';
        const clientId = cfg.drive_client_id || '';

        // Si no hay token pero hay clientId, solicitar autorización con el gesto de clic del usuario
        if (!token && clientId) {
          setConnectingDrive(true);
          const authRes = await requestGoogleDriveOAuthToken(clientId);
          setConnectingDrive(false);
          if (authRes.success && authRes.token) {
            token = authRes.token;
            setDriveToken(token);
          } else {
            setDriveError(authRes.error || 'Error al conectar con Google Drive');
            return;
          }
        }
      }

      const cleanDesc = stripDescriptionTags(data.descripcion);

      // ── 1. Crear el video con el nombre de archivo para la app y el título para YouTube ──
      const newVideo: Video = {
        id: newVideoId,
        cuenta_id: data.cuenta_id,
        campana_id: data.campana_id,
        titulo: officialTitle,
        titulo_youtube: isYouTube ? cleanShortTitle : undefined,
        nombre_archivo: isYouTube ? finalFileName : undefined,
        ruta_archivo_local: localFilePath.trim() || undefined,
        descripcion_aprobada_ia: cleanDesc,
        thumbnail_color: isYouTube ? '#ef4444' : '#10b981',
        thumbnail_url: undefined,
        drive_file_url: initialDriveUrl,
        programado_para: programadoPara,
        estado: 'PROGRAMADO',
        vistas_obtenidas: 0,
        ganancias_estimadas: 0,
        auto_reprogramacion: data.auto_reprogramacion,
        reintentos_alerta: 0,
      };

      await addVideo(newVideo);

      // Si la campaña aún no tenía vinculada esta cuenta (cuenta nueva), vincularla automáticamente
      if (data.campana_id && data.cuenta_id) {
        const camp = campaigns.find((c) => c.id === data.campana_id);
        if (camp && Array.isArray(camp.cuentas_ids) && !camp.cuentas_ids.includes(data.cuenta_id)) {
          const updatedIds = [...camp.cuentas_ids, data.cuenta_id];
          useAppStore.getState().updateCampaign(camp.id, { cuentas_ids: updatedIds }).catch(() => {});
        }
      }

      // ── 2. Si requiere subida a Drive, registrar estado inicial (comprimiendo en segundo plano) ──
      if (needsDriveUpload) {
        setDriveUploadCompressing(newVideoId);
      }

      // ── 3. Notificación visible para el usuario ──
      createNotification({
        tipo: 'info',
        titulo: isYouTube ? 'Nuevo YouTube Short programado' : 'Nuevo video programado',
        mensaje: needsDriveUpload
          ? `"${finalFileName}" programado. Comprimiendo y subiendo a Google Drive en segundo plano...`
          : `"${finalFileName}" programado para el ${format(programadoPara, 'dd/MM/yyyy HH:mm')}.`,
        cuenta_id: data.cuenta_id,
        origen: isYouTube ? 'youtube' : 'sistema',
      });

      // ── 4. CERRAR INMEDIATAMENTE EL MODAL para permitir programar el siguiente video rápido ──
      closeScheduleModal();
      setVideoFile(null);
      setThumbnailFile(null);
      setThumbnailPreview(null);
      setVideoTitle('');
      setShortTitle('');
      setDebouncedVideoTitle('');
      setManualDriveUrl('');
      setLocalFilePath('');
      setDriveSuccessUrl(null);
      setDriveError(null);

      // ── 5. Si requiere subida a Drive, delegar a módulo desacoplado (Problema 4 - libera memoria) ──
      if (needsDriveUpload && fileToUpload) {
        if (token && folderId) {
          const customFileName = (videoTitle.trim() || fileToUpload.name.replace(/\.[^/.]+$/, '')).trim();
          startBackgroundDriveUpload({
            videoId: newVideoId,
            videoTitle: finalFileName,
            customFileName,
            file: fileToUpload,
            thumbFile: thumbToUpload,
            folderId,
            token,
            cuentaId: data.cuenta_id,
          });
        } else {
          setDriveUploadError(newVideoId, 'Google Drive no configurado o falta autorización.');
        }
      }
    } finally {
      isSchedulingRef.current = false;
      setIsScheduling(false);
    }
  };

  const currentFecha = watch('fecha');
  const targetDateObj = useMemo(() => {
    if (currentFecha) {
      const parts = currentFecha.split('-').map(Number);
      if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
        return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
      }
    }
    return scheduleModalDate ? new Date(scheduleModalDate) : new Date();
  }, [currentFecha, scheduleModalDate]);

  const displayDateStr = format(targetDateObj, "EEEE, d 'de' MMMM yyyy", { locale: es });

  // Optimización CPU (Problema 3): Pre-agrupar conteo de videos por fecha y cuenta en O(videos), recalculado SOLO si cambia 'videos' o 'accounts'
  const videosCountByDateAndAccount = useMemo(() => {
    const map = new Map<string, Record<string, number>>();
    const accountMap = new Map(accounts.map((a) => [a.id, a]));
    for (const v of videos) {
      if (v.estado === 'CANCELADO' || !v.cuenta_id) continue;
      try {
        const vDateStr = typeof v.programado_para === 'string'
          ? (v.programado_para as string).slice(0, 10)
          : format(new Date(v.programado_para), 'yyyy-MM-dd');
        let counts = map.get(vDateStr);
        if (!counts) {
          counts = {};
          map.set(vDateStr, counts);
        }
        const acc = accountMap.get(v.cuenta_id) || accounts.find(a => a.username.trim().replace(/^@/, '').toLowerCase() === (v.cuenta_id || '').trim().replace(/^@/, '').toLowerCase());
        const resolvedAccId = acc?.id || v.cuenta_id;
        counts[resolvedAccId] = (counts[resolvedAccId] || 0) + 1;
      } catch {
        // Ignorar fechas inválidas
      }
    }
    return map;
  }, [videos, accounts]);

  const accountQuotaStats = useMemo(() => {
    const targetDateStr = currentFecha || (scheduleModalDate ? format(scheduleModalDate, 'yyyy-MM-dd') : format(new Date(), 'yyyy-MM-dd'));
    const activeAccounts = accounts.filter(a => a.activo);
    // Búsqueda O(1) en el Map precalculado sin iterar sobre todos los videos
    const countsByAccount = videosCountByDateAndAccount.get(targetDateStr) || {};

    return activeAccounts.map(account => {
      const count = countsByAccount[account.id] || 0;
      const target = account.publicaciones_estimadas_diarias ?? 3;
      const missing = Math.max(0, target - count);

      return {
        id: account.id,
        account,
        count,
        target,
        missing,
        isCompleted: count >= target,
        isOver: count > target,
      };
    });
  }, [accounts, videosCountByDateAndAccount, currentFecha, scheduleModalDate]);

  const totalMissing = accountQuotaStats.reduce((sum, item) => sum + item.missing, 0);
  const totalTarget = accountQuotaStats.reduce((sum, item) => sum + item.target, 0);
  const totalScheduled = accountQuotaStats.reduce((sum, item) => sum + item.count, 0);
  const selectedAccountStat = accountQuotaStats.find(s => s.id === selectedCuentaId);

  // Pre-tokenizar videos existentes una sola vez (memoizado) para no saturar la CPU al escribir
  // Comprueba únicamente el nombre del archivo de los videos anteriores programados, nunca el título del Short de YouTube
  const preparedVideoTokens = useMemo(() => {
    return videos
      .filter((v) => v.estado !== 'CANCELADO')
      .map((v) => {
        const fileName = v.nombre_archivo || v.titulo;
        return {
          video: v,
          fileName,
          cleanFile: cleanTitleForComparison(fileName),
          tokens: getTokens(fileName),
          account: accounts.find((a) => a.id === v.cuenta_id),
        };
      });
  }, [videos, accounts]);

  // Análisis anti-duplicados optimizado: comprueba ÚNICAMENTE el input "Nombre del archivo del video"
  const duplicateAnalysis = useMemo(() => {
    const fileQuery = debouncedVideoTitle.trim();

    if (!fileQuery) {
      return { status: 'idle', exactMatch: null, matchAccount: null, matchSource: 'archivo', similarMatches: [], topScore: 0 };
    }

    const normFileQuery = cleanTitleForComparison(fileQuery);
    const queryTokens = getTokens(fileQuery);

    if (!normFileQuery) {
      return { status: 'idle', exactMatch: null, matchAccount: null, matchSource: 'archivo', similarMatches: [], topScore: 0 };
    }

    // 1. Coincidencia exacta con el nombre de archivo de videos anteriores programados
    const exactFileItem = preparedVideoTokens.find(item => item.cleanFile === normFileQuery);
    if (exactFileItem) {
      return {
        status: 'exact_duplicate',
        exactMatch: exactFileItem.video,
        matchAccount: exactFileItem.account,
        matchSource: 'archivo',
        similarMatches: [{ video: exactFileItem.video, score: 100, account: exactFileItem.account }],
        topScore: 100,
      };
    }

    // 2. Coincidencia por subcadena o tokens del nombre del archivo
    if (queryTokens.length === 0) {
      return { status: 'available', exactMatch: null, matchAccount: null, matchSource: 'archivo', similarMatches: [], topScore: 0 };
    }

    const scored = preparedVideoTokens
      .map(({ video, cleanFile: vClean, tokens: vTokens, account }) => {
        if (normFileQuery.length > 5 && vClean.length > 5 && (vClean.includes(normFileQuery) || normFileQuery.includes(vClean))) {
          return { video, score: 90, account };
        }

        if (vTokens.length === 0) return { video, score: 0, account };
        const common = queryTokens.filter(t => vTokens.includes(t));
        const score = Math.round((common.length / Math.max(queryTokens.length, vTokens.length)) * 100);
        return { video, score, account };
      })
      .filter(item => item.score >= 40)
      .sort((a, b) => b.score - a.score);

    if (scored.length > 0) {
      return {
        status: 'similar_found',
        exactMatch: null,
        matchAccount: null,
        matchSource: 'archivo',
        similarMatches: scored.slice(0, 3),
        topScore: scored[0].score,
      };
    }

    return {
      status: 'available',
      exactMatch: null,
      matchAccount: null,
      matchSource: 'archivo',
      similarMatches: [],
      topScore: 0,
    };
  }, [debouncedVideoTitle, preparedVideoTokens]);

  const [modalDragHover, setModalDragHover] = useState<'video' | 'image' | null>(null);

  const handleModalDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
      const itemType = e.dataTransfer.items?.[0]?.type || '';
      if (itemType.startsWith('image/')) setModalDragHover('image');
      else if (itemType.startsWith('video/')) setModalDragHover('video');
      else setModalDragHover('video');
    }
  };

  const handleModalDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.relatedTarget && (e.currentTarget as Node).contains(e.relatedTarget as Node)) {
      return;
    }
    setModalDragHover(null);
  };

  const handleModalDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setModalDragHover(null);

    let file: File | null = null;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      file = e.dataTransfer.files[0];
    } else if (e.dataTransfer.items) {
      for (let i = 0; i < e.dataTransfer.items.length; i++) {
        if (e.dataTransfer.items[i].kind === 'file') {
          file = e.dataTransfer.items[i].getAsFile();
          if (file) break;
        }
      }
    }

    if (!file) return;

    if (isImageFile(file)) {
      handleThumbnailChange(file);
    } else {
      setVideoFile(file);
      const cleanName = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ').trim();
      setVideoTitle(cleanName);
      if (!shortTitle) setShortTitle(cleanName);
      const detectedPath = extractBestLocalPathFromFile(
        file as File & { path?: string },
        defaultLocalFolderRef.current
      );
      setLocalFilePath(detectedPath.value);
    }
  };

  const cfg = getCachedConfig();
  const folderIdConfigured = cfg.drive_folder_id;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4">
      {/* Overlay oscuro sin blur excesivo */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.15 }}
        onClick={handleAttemptClose}
        className="fixed inset-0 bg-black/80"
      />

      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 12 }}
        transition={{ duration: 0.18, ease: 'easeOut' }}
        onDragOver={handleModalDragOver}
        onDragLeave={handleModalDragLeave}
        onDrop={handleModalDrop}
        className="relative z-10 w-full max-w-xl bg-[#161414] rounded-3xl border border-white/10 shadow-2xl overflow-hidden h-[90vh] max-h-[820px] flex flex-col will-change-transform"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Overlay cuando se arrastra archivo sobre el modal de programación */}
        <AnimatePresence>
          {modalDragHover && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 z-50 bg-black/90 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center border-2 border-dashed rounded-3xl m-2 pointer-events-none"
              style={{
                borderColor: modalDragHover === 'image' ? '#f472b6' : '#f97316',
              }}
            >
              {modalDragHover === 'image' ? (
                <>
                  <div className="w-14 h-14 rounded-2xl bg-pink-500/20 border border-pink-400/40 flex items-center justify-center mb-2.5 text-pink-300">
                    <ImageIcon size={28} className="animate-bounce" />
                  </div>
                  <h4 className="text-sm font-bold text-white mb-1">
                    ¡Soltar imagen para usar como miniatura del Short!
                  </h4>
                  <p className="text-[11px] text-pink-200/80 max-w-xs">
                    Esta imagen se subirá a Google Drive y se aplicará como portada de YouTube.
                  </p>
                </>
              ) : (
                <>
                  <div className="w-14 h-14 rounded-2xl bg-orange-500/20 border border-orange-400/40 flex items-center justify-center mb-2.5 text-orange-400">
                    <FileVideo size={28} className="animate-bounce" />
                  </div>
                  <h4 className="text-sm font-bold text-white mb-1">
                    ¡Soltar video para esta publicación!
                  </h4>
                  <p className="text-[11px] text-orange-200/80 max-w-xs">
                    Se cargará el video y su título para completar la programación.
                  </p>
                </>
              )}
            </motion.div>
          )}
        </AnimatePresence>

            {/* Header */}
            <div className="px-5 py-3.5 border-b border-white/[0.07] bg-white/[0.015] space-y-2.5">
              <div className="flex items-start justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-bold text-white">Configurar Publicación</h2>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    Arrastra el video a cualquier parte de la pantalla o usa el área de abajo
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAttemptClose}
                  className="w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-white/10 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white transition-all shrink-0 ml-2 cursor-pointer"
                  title="Cerrar"
                >
                  <X size={16} />
                </button>
              </div>

              {/* Aviso Fecha programada: dentro del header, debajo del título y subtítulo */}
              {displayDateStr && (
                <div className="p-2.5 rounded-xl bg-[#1e1b1b] border border-white/10 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <Calendar size={13} className="text-orange-400 shrink-0" />
                    <div>
                      <span className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider font-semibold">
                        Fecha programada: 
                      </span>
                      <span className="text-xs font-bold text-white capitalize ml-1">
                        {displayDateStr}
                      </span>
                    </div>
                  </div>
                  {videoFile && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-lg bg-orange-500/15 text-orange-400 border border-orange-500/25 flex items-center gap-1">
                      <CheckCircle2 size={11} /> Cargado
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Form */}
            <form id="schedule-modal-form" onSubmit={handleSubmit(onSubmit)} className="px-5 py-3 space-y-3.5 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]">
              {/* Dropzone Video */}
              {videoFile ? (
                /* Video cargado: card compacta con botón X para eliminar */
                <div className="rounded-xl border border-orange-500/30 bg-orange-500/5 p-3 space-y-2">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-orange-500/20 border border-orange-500/40 flex items-center justify-center text-orange-400 shrink-0">
                      <FileVideo size={18} />
                    </div>
                    <div className="text-left min-w-0 flex-1">
                      <p className="text-xs font-bold text-white truncate">{videoFile.name}</p>
                      <p className="text-[10px] text-orange-400 font-mono mt-0.5">
                        {(videoFile.size / (1024 * 1024)).toFixed(2)} MB • HD
                      </p>
                    </div>
                    {/* Botón cambiar */}
                    <label className="text-[10px] text-orange-400 hover:text-orange-300 underline cursor-pointer">
                      Cambiar
                      <input
                        type="file"
                        accept="video/*"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) onDrop([f]);
                        }}
                      />
                    </label>
                    {/* Botón X para eliminar video */}
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setVideoFile(null); setVideoTitle(''); setDebouncedVideoTitle(''); setLocalFilePath(''); setExtractedAudio(null); setDriveSuccessUrl(null); setDriveError(null); }}
                      className="w-6 h-6 rounded-lg bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-400 hover:bg-red-500/30 hover:text-red-300 transition-all"
                      title="Eliminar video"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>

                  {/* Estado del video */}
                  <div className="p-2 rounded-lg bg-black/30 border border-white/10 flex items-center justify-between gap-2 text-[10px]">
                    {extractingAudio ? (
                      <div className="flex items-center gap-1.5 text-amber-300 font-medium">
                        <Loader2 size={11} className="animate-spin text-amber-400" />
                        <span>Extrayendo audio para análisis IA...</span>
                      </div>
                    ) : extractedAudio ? (
                      <div className="flex items-center gap-1.5 text-orange-300 font-semibold">
                        <Sparkles size={11} className="text-orange-400" />
                        <span>Audio listo: {extractedAudio.durationSeconds}s — IA usará subtítulos</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
                        <FileVideo size={11} />
                        <span>Video listo para programar y subir a Drive</span>
                      </div>
                    )}
                    <span className="text-[9px] px-1.5 py-0.5 rounded bg-white/5 text-[var(--text-secondary)] font-mono shrink-0">
                      100% HD
                    </span>
                  </div>
                </div>
              ) : (
                /* Sin video: zona de drop limpia */
                <div
                  {...getRootProps()}
                  className={cn(
                    'rounded-xl border-2 border-dashed p-5 text-center cursor-pointer transition-colors',
                    isDragActive
                      ? 'border-orange-400 bg-orange-500/15'
                      : 'border-white/10 hover:border-orange-500/40 hover:bg-white/[0.02]'
                  )}
                >
                  <input {...getInputProps()} />
                  <Upload size={20} className={cn('mx-auto mb-2', isDragActive ? 'text-orange-400' : 'text-[var(--text-muted)]')} />
                  <p className="text-xs font-semibold text-white">
                    {isDragActive ? '¡Suelta el video aquí!' : 'Arrastra o selecciona el archivo de video'}
                  </p>
                  <p className="text-[10px] text-[var(--text-muted)] mt-0.5">MP4, MOV, WEBM, AVI</p>
                </div>
              )}

              {/* ── MODO ESTÁNDAR (Instagram, TikTok, Facebook, etc.): TÍTULO / NOMBRE DE ARCHIVO & ANTI-DUPLICADOS ── */}
              {!isYouTube && (
                <div className="space-y-2">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <FileVideo size={13} className="text-orange-400" />
                        <span>Nombre / Título del Archivo de Video</span>
                      </label>
                      <span className="text-[10px] text-orange-400 font-mono flex items-center gap-1">
                        <ShieldCheck size={11} />
                        Anti-Duplicados en tiempo real
                      </span>
                    </div>
                    <input
                      type="text"
                      value={videoTitle}
                      onChange={(e) => setVideoTitle(e.target.value)}
                      placeholder="Título o nombre del archivo del video..."
                      className="w-full rounded-xl px-3 py-2.5 text-xs text-white border border-white/10 focus:border-orange-500/60 outline-none bg-[#121111] transition-colors hover:border-orange-500/30"
                    />
                    <p className="text-[10px] text-[var(--text-muted)] mt-1">
                      Nombre o tema del archivo de video. El sistema verifica si este archivo ya existe o se ha publicado con anterioridad.
                    </p>
                  </div>

                  {/* Estado del Verificador Anti-Duplicados para el archivo */}
                  {videoTitle.trim() && (
                    <div className="space-y-2 pt-1">
                      {duplicateAnalysis.status === 'exact_duplicate' && duplicateAnalysis.exactMatch && (
                        <div className="p-3.5 rounded-2xl bg-gradient-to-r from-red-950/70 via-rose-950/50 to-red-950/70 border border-red-500/40 text-xs space-y-2 shadow-[0_0_20px_rgba(239,68,68,0.18)]">
                          <div className="flex items-center gap-2 text-red-300 font-bold">
                            <ShieldAlert size={16} className="text-red-400 shrink-0 animate-pulse" />
                            <span>
                              🚨 ALERTA: Este nombre de archivo de video ya existe en videos anteriores
                            </span>
                          </div>
                          <p className="text-[11px] text-red-200/90 leading-relaxed">
                            El Verificador Anti-Duplicados detectó que ya existe un video programado o publicado con este nombre de archivo:
                          </p>
                          <div className="p-2.5 rounded-xl bg-black/50 border border-red-500/30 text-[11px] space-y-1">
                            <div className="flex items-center justify-between text-white font-semibold">
                              <span className="truncate">"{duplicateAnalysis.exactMatch.nombre_archivo || duplicateAnalysis.exactMatch.titulo}"</span>
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-red-500/25 text-red-300 border border-red-500/40 font-mono uppercase">
                                {duplicateAnalysis.exactMatch.estado}
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[10px] text-slate-300 pt-0.5">
                              <span>Cuenta: <b>@{duplicateAnalysis.matchAccount?.username || 'cuenta'}</b> ({duplicateAnalysis.matchAccount?.plataforma})</span>
                              <span>
                                {(() => {
                                  try {
                                    const d = duplicateAnalysis.exactMatch.publicado_en || duplicateAnalysis.exactMatch.programado_para;
                                    return d ? format(new Date(d), 'dd/MM/yyyy HH:mm') : '';
                                  } catch {
                                    return '';
                                  }
                                })()}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}

                      {duplicateAnalysis.status === 'similar_found' && (
                        <div className="p-3.5 rounded-2xl bg-gradient-to-r from-amber-950/60 via-orange-950/40 to-amber-950/60 border border-amber-500/40 text-xs space-y-2 shadow-[0_0_20px_rgba(245,158,11,0.12)]">
                          <div className="flex items-center gap-2 text-amber-300 font-bold">
                            <AlertTriangle size={16} className="text-amber-400 shrink-0" />
                            <span>⚠️ Posible archivo duplicado ({duplicateAnalysis.topScore}% de similitud detectada)</span>
                          </div>
                          <p className="text-[11px] text-amber-200/90 leading-relaxed">
                            Se encontraron videos anteriores con nombres de archivo muy parecidos. Verifica si no se trata del mismo video:
                          </p>
                          <div className="space-y-1.5">
                            {duplicateAnalysis.similarMatches.map(({ video, score, account }) => (
                              <div key={video.id} className="p-2 rounded-xl bg-black/40 border border-amber-500/25 text-[10px] flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="font-semibold text-white truncate">"{video.nombre_archivo || video.titulo}"</p>
                                  <p className="text-[9px] text-slate-400">
                                    @{account?.username} • {(() => {
                                      try {
                                        const d = video.publicado_en || video.programado_para;
                                        return d ? format(new Date(d), 'dd/MM/yyyy') : '';
                                      } catch { return ''; }
                                    })()} • {video.estado}
                                  </p>
                                </div>
                                <span className="text-[9px] font-mono font-bold text-amber-400 shrink-0 px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20">
                                  {score}% coincidencia
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {duplicateAnalysis.status === 'available' && (
                        <div className="p-2.5 rounded-xl bg-orange-950/20 border border-orange-500/30 text-xs flex items-center justify-between gap-2 text-orange-300">
                          <div className="flex items-center gap-2 text-[11px]">
                            <ShieldCheck size={15} className="text-orange-400 shrink-0" />
                            <span className="font-medium">
                              <b>Verificador Anti-Duplicados:</b> Nombre de archivo no registrado anteriormente. Disponible.
                            </span>
                          </div>
                          <span className="text-[9px] px-2 py-0.5 rounded-full bg-orange-500/20 text-orange-300 border border-orange-500/30 font-semibold uppercase">
                            Disponible
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* ── MODO YOUTUBE SHORT: INPUTS SEPARADOS PARA NOMBRE DE ARCHIVO Y TÍTULO DE SHORT ── */}
              {isYouTube && (
                <div className="p-3.5 rounded-2xl bg-gradient-to-r from-red-950/40 via-[#180d12] to-red-950/30 border border-red-500/35 text-xs space-y-3 shadow-[0_0_25px_rgba(239,68,68,0.12)]">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-red-300 font-bold">
                      <Play size={15} className="text-red-400 fill-red-400" />
                      <span>Configuración YouTube Short (Reel)</span>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-red-500/20 text-red-300 border border-red-500/40 font-semibold flex items-center gap-1">
                      <Sparkles size={10} className="text-red-400" />
                      Modo Short Activo
                    </span>
                  </div>

                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    Este video se publicará en YouTube como un <b>Short / Reel vertical</b>. Al subir el video, el nombre del archivo solo se coloca en <b>Nombre del archivo del video</b> (que verifica duplicados), y al pulsar <b>Generar con IA</b> se creará tanto el título del Short como su descripción.
                  </p>

                  {/* 1. Input: Nombre del archivo del video */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <FileVideo size={13} className="text-orange-400" />
                        <span>Nombre del archivo del video</span>
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-orange-500/20 text-orange-300 border border-orange-500/30 font-mono">
                          Archivo / Anti-Duplicados
                        </span>
                      </label>
                      {videoFile && (
                        <span className="text-[10px] text-orange-400 font-mono truncate max-w-[200px]" title={videoFile.name}>
                          {videoFile.name}
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      value={videoTitle}
                      onChange={(e) => setVideoTitle(e.target.value)}
                      placeholder="Nombre o archivo del video (ej. MiVideoOriginal_01)..."
                      className="w-full rounded-xl px-3 py-2.5 text-xs text-white border border-white/10 focus:border-orange-500/60 outline-none bg-[#121111] transition-colors hover:border-orange-500/30"
                    />
                    <p className="text-[10px] text-[var(--text-muted)]">
                      Único campo que comprueba si ya existe un nombre de archivo igual en los videos programados anteriormente (no se subirá como título a YouTube).
                    </p>
                  </div>

                  {/* Estado del Verificador Anti-Duplicados (comprueba SOLO el input Nombre del archivo del video) */}
                  {videoTitle.trim() && (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] text-orange-400 font-mono flex items-center gap-1">
                          <ShieldCheck size={11} />
                          Verificador Anti-Duplicados (Solo Nombre del Archivo)
                        </span>
                      </div>
                      {duplicateAnalysis.status === 'exact_duplicate' && duplicateAnalysis.exactMatch && (
                        <div className="p-3.5 rounded-2xl bg-gradient-to-r from-red-950/70 via-rose-950/50 to-red-950/70 border border-red-500/40 text-xs space-y-2 shadow-[0_0_20px_rgba(239,68,68,0.18)]">
                          <div className="flex items-center gap-2 text-red-300 font-bold">
                            <ShieldAlert size={16} className="text-red-400 shrink-0 animate-pulse" />
                            <span>
                              🚨 ALERTA: Este nombre de archivo de video ya existe en videos anteriores
                            </span>
                          </div>
                          <p className="text-[11px] text-red-200/90 leading-relaxed">
                            El Verificador Anti-Duplicados detectó que ya existe una publicación previa registrada con este nombre de archivo:
                          </p>
                          <div className="p-2.5 rounded-xl bg-black/50 border border-red-500/30 text-[11px] space-y-1">
                            <div className="flex items-center justify-between text-white font-semibold">
                              <span className="truncate">"{duplicateAnalysis.exactMatch.nombre_archivo || duplicateAnalysis.exactMatch.titulo}"</span>
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-red-500/25 text-red-300 border border-red-500/40 font-mono uppercase">
                                {duplicateAnalysis.exactMatch.estado}
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[10px] text-slate-300 pt-0.5">
                              <span>Cuenta: <b>@{duplicateAnalysis.matchAccount?.username || 'cuenta'}</b> ({duplicateAnalysis.matchAccount?.plataforma})</span>
                              <span>
                                {(() => {
                                  try {
                                    const d = duplicateAnalysis.exactMatch.publicado_en || duplicateAnalysis.exactMatch.programado_para;
                                    return d ? format(new Date(d), 'dd/MM/yyyy HH:mm') : '';
                                  } catch {
                                    return '';
                                  }
                                })()}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}

                      {duplicateAnalysis.status === 'similar_found' && (
                        <div className="p-3.5 rounded-2xl bg-gradient-to-r from-amber-950/60 via-orange-950/40 to-amber-950/60 border border-amber-500/40 text-xs space-y-2 shadow-[0_0_20px_rgba(245,158,11,0.12)]">
                          <div className="flex items-center gap-2 text-amber-300 font-bold">
                            <AlertTriangle size={16} className="text-amber-400 shrink-0" />
                            <span>⚠️ Posible nombre de archivo duplicado ({duplicateAnalysis.topScore}% de similitud detectada)</span>
                          </div>
                          <p className="text-[11px] text-amber-200/90 leading-relaxed">
                            Se encontraron videos programados anteriormente con nombres de archivo muy parecidos:
                          </p>
                          <div className="space-y-1.5">
                            {duplicateAnalysis.similarMatches.map(({ video, score, account }) => (
                              <div key={video.id} className="p-2 rounded-xl bg-black/40 border border-amber-500/25 text-[10px] flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="font-semibold text-white truncate">"{video.nombre_archivo || video.titulo}"</p>
                                  <p className="text-[9px] text-slate-400">
                                    @{account?.username} • {(() => {
                                      try {
                                        const d = video.publicado_en || video.programado_para;
                                        return d ? format(new Date(d), 'dd/MM/yyyy') : '';
                                      } catch { return ''; }
                                    })()} • {video.estado}
                                  </p>
                                </div>
                                <span className="text-[9px] font-mono font-bold text-amber-400 shrink-0 px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20">
                                  {score}% coincidencia
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {duplicateAnalysis.status === 'available' && (
                        <div className="p-2.5 rounded-xl bg-orange-950/20 border border-orange-500/30 text-xs flex items-center justify-between gap-2 text-orange-300">
                          <div className="flex items-center gap-2 text-[11px]">
                            <ShieldCheck size={15} className="text-orange-400 shrink-0" />
                            <span className="font-medium">
                              <b>Verificador Anti-Duplicados:</b> Nombre de archivo disponible (no existe en videos anteriores).
                            </span>
                          </div>
                          <span className="text-[9px] px-2 py-0.5 rounded-full bg-orange-500/20 text-orange-300 border border-orange-500/30 font-semibold uppercase">
                            Disponible
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 2. Input: Título del Short en YouTube (Aparte, no valida duplicados, se autogenera al pulsar Generar con IA) */}
                  <div className="space-y-1 pt-1 border-t border-red-500/20">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <Play size={13} className="text-red-400 fill-red-400" />
                        <span>Título del Video en YouTube (Short)</span>
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 border border-red-500/30 font-mono">
                          Para YouTube • IA
                        </span>
                      </label>
                      <span className="text-[10px] text-red-300 font-mono">
                        {shortTitle.length}/100 caracteres
                      </span>
                    </div>
                    <div className="relative">
                      <input
                        type="text"
                        value={shortTitle}
                        onChange={(e) => setShortTitle(e.target.value.slice(0, 100))}
                        placeholder="Vacío al subir • Escríbelo o pulsa 'Generar con IA ✨' abajo para crearlo..."
                        className="w-full rounded-xl px-3 py-2.5 text-xs text-white border border-red-500/40 focus:border-red-400 outline-none bg-black/50 transition-colors pr-20"
                      />
                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-mono px-2 py-0.5 rounded bg-red-500/25 text-red-300 border border-red-500/40 font-semibold">
                        #Shorts
                      </span>
                    </div>
                    <p className="text-[10px] text-[var(--text-muted)]">
                      Título visible en YouTube para este Short. Al hacer clic en <b>Generar con IA ✨</b>, se creará automáticamente un título atractivo relacionado al video junto con su descripción.
                    </p>
                  </div>

                  {/* Subir Miniatura para YouTube */}
                  <div className="space-y-1.5 pt-2 border-t border-red-500/20">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <ImageIcon size={13} className="text-red-400" />
                        <span>Miniatura Personalizada para YouTube (Opcional)</span>
                      </label>
                      {thumbnailFile && (
                        <span className="text-[10px] text-orange-400 font-semibold flex items-center gap-1">
                          <CheckCircle2 size={11} /> {(thumbnailFile.size / 1024).toFixed(0)} KB
                        </span>
                      )}
                    </div>

                    {thumbnailPreview ? (
                      <div className="p-2.5 rounded-xl bg-black/60 border border-red-500/30 flex items-center gap-3">
                        <div className="w-16 h-20 rounded-lg overflow-hidden border border-white/20 shrink-0 bg-black/80 flex items-center justify-center">
                          <img
                            src={thumbnailPreview}
                            alt="Miniatura YouTube"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="min-w-0 flex-1 text-left">
                          <p className="text-xs font-semibold text-white truncate">
                            {thumbnailFile?.name || 'miniatura.jpg'}
                          </p>
                          <p className="text-[10px] text-slate-400 mt-0.5">
                            Esta imagen se aplicará como portada de tu Short al publicar en YouTube.
                          </p>
                          <label className="inline-block mt-1 text-[11px] text-red-300 hover:text-red-200 underline cursor-pointer">
                            Cambiar miniatura
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) handleThumbnailChange(f);
                              }}
                            />
                          </label>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleThumbnailChange(null)}
                          className="p-2 rounded-lg bg-red-500/20 text-red-400 hover:bg-red-500/30 hover:text-red-300 shrink-0 cursor-pointer transition-colors"
                          title="Eliminar miniatura"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ) : (
                      <label className="flex flex-col items-center justify-center p-3.5 rounded-xl border border-dashed border-red-500/35 hover:border-red-400 hover:bg-red-500/5 cursor-pointer transition-colors text-center group">
                        <Upload size={18} className="text-red-400 group-hover:scale-110 transition-transform mb-1" />
                        <span className="text-xs text-white font-medium">
                          Subir imagen de miniatura (.jpg o .png)
                        </span>
                        <span className="text-[10px] text-slate-400 mt-0.5">
                          Recomendado vertical: 1080x1920 (9:16) o estándar 1280x720
                        </span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleThumbnailChange(f);
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* Sub-card: Estado de Google Drive */}
              {videoFile && (
                <div className="p-3 rounded-xl bg-[#1e1b1b] border border-white/10 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <HardDrive size={14} className="text-orange-400" />
                      <span className="font-semibold text-white">Google Drive:</span>
                      {folderIdConfigured ? (
                        <span className="text-[11px] text-orange-300 font-mono truncate max-w-[150px]">
                          Carpeta ID: {folderIdConfigured}
                        </span>
                      ) : (
                        <span className="text-[11px] text-amber-400">Sin carpeta asignada en Settings</span>
                      )}
                    </div>

                    {driveToken ? (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-orange-500/15 text-orange-400 border border-orange-500/30 font-semibold flex items-center gap-1">
                        <Check size={10} /> Conectado
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleConnectDrive}
                        disabled={connectingDrive}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-orange-500/20 border border-orange-500/40 text-orange-300 hover:bg-orange-500/30 text-[10px] font-bold transition-all disabled:opacity-50"
                      >
                        {connectingDrive ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <KeyRound size={11} />
                        )}
                        <span>Conectar Drive</span>
                      </button>
                    )}
                  </div>

                  {/* Barra de progreso de subida a Drive */}
                  {uploadingDrive && (
                    <div className="space-y-1 pt-1">
                      <div className="flex justify-between text-[10px] text-orange-300">
                        <span>Subiendo archivo a Google Drive...</span>
                        <span>{uploadProgress}%</span>
                      </div>
                      <div className="w-full h-1.5 bg-[#121111] rounded-full overflow-hidden border border-orange-500/30">
                        <div
                          className="h-full bg-gradient-to-r from-orange-500 to-amber-500 transition-all duration-200"
                          style={{ width: `${uploadProgress}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {driveSuccessUrl && (
                    <p className="text-[10px] text-orange-400 truncate">
                      ✅ Subido con éxito: {driveSuccessUrl}
                    </p>
                  )}

                  {driveError && (
                    <div className="p-3 rounded-xl bg-red-950/40 border border-red-500/30 text-xs space-y-2">
                      <p className="text-[11px] text-red-300 flex items-start gap-1.5 leading-snug">
                        <AlertCircle size={14} className="shrink-0 text-red-400 mt-0.5" />
                        <span>{driveError}</span>
                      </p>
                      {(driveError.includes('drive.googleapis.com') ||
                        driveError.includes('disabled') ||
                        driveError.includes('has not been used')) && (
                        <a
                          href="https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=149769622108"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-200 text-[11px] font-bold transition-all"
                        >
                          <span>👉 Habilitar Google Drive API en tu Proyecto de Google Cloud</span>
                          <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                  )}

                  {/* Campo para ingresar enlace de Google Drive manualmente */}
                  <div className="pt-2 border-t border-white/10">
                    <label className="text-[11px] font-semibold text-orange-300 block mb-1">
                      O pega el enlace de Google Drive manualmente:
                    </label>
                    <input
                      type="text"
                      value={manualDriveUrl}
                      onChange={(e) => setManualDriveUrl(e.target.value)}
                      placeholder="https://drive.google.com/file/d/.../view"
                      className="w-full rounded-lg px-2.5 py-2 text-xs text-white border border-white/10 focus:border-orange-500/60 outline-none bg-[#121111] font-mono transition-colors hover:border-orange-500/30"
                    />
                    <p className="text-[10px] text-[var(--text-muted)] mt-0.5">
                      Si pegas el enlace aquí, se usará directamente sin requerir inicio de sesión en Google.
                    </p>
                  </div>
                </div>
              )}

              {/* Ubicación local opcional del archivo para Bot / API Externa */}
              <div className="p-3 rounded-xl bg-[#1e1b1b]/80 border border-white/10 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                    <HardDrive size={13} className="text-cyan-400" />
                    <span>Ubicación local del archivo (Opcional · Bot Externo)</span>
                  </label>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/25 font-mono">
                    Prioridad 1 API
                  </span>
                </div>
                <input
                  type="text"
                  value={localFilePath}
                  onChange={(e) => setLocalFilePath(e.target.value)}
                  onBlur={() => {
                    if (!videoTitle.trim() && localFilePath.trim()) {
                      const base = localFilePath.trim().split(/[/\\]/).pop() || '';
                      const cleanBase = base.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ').trim();
                      if (cleanBase) {
                        setVideoTitle(cleanBase);
                        setDebouncedVideoTitle(cleanBase);
                      }
                    }
                  }}
                  placeholder="Ej: C:\Videos\TikTok\clip_042.mp4"
                  className="w-full rounded-xl px-3 py-2 text-xs text-white border border-white/10 focus:border-cyan-500/60 outline-none bg-[#121111] font-mono transition-colors hover:border-cyan-500/30 placeholder:text-[var(--text-muted)]"
                />
                <p className="text-[10px] text-[var(--text-muted)] leading-snug">
                  Se llena automáticamente solo con la ruta completa real (nunca solo el nombre). Para que el navegador la arme al arrastrar o elegir un video, guarda tu carpeta base abajo una sola vez.
                </p>
                <div className="pt-1.5 border-t border-white/5 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={defaultLocalFolder}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDefaultLocalFolder(val);
                        defaultLocalFolderRef.current = val;
                        if (typeof window !== 'undefined') {
                          localStorage.setItem('autopublish_default_local_folder', val.trim());
                        }
                        if (videoFile) {
                          const next = extractBestLocalPathFromFile(
                            videoFile as File & { path?: string },
                            val
                          );
                          setLocalFilePath(next.value);
                        }
                      }}
                      onBlur={() => {
                        saveExternalApiConfig({ default_local_folder: defaultLocalFolder.trim() }).catch(() => {});
                      }}
                      placeholder="Carpeta base (ej: C:\Videos\TikTok)"
                      className="flex-1 rounded-lg px-2.5 py-1.5 text-[11px] text-cyan-200 border border-cyan-500/25 focus:border-cyan-400/60 outline-none bg-[#121111] font-mono placeholder:text-[var(--text-muted)]"
                    />
                    <span className="text-[9px] text-zinc-400 shrink-0">Carpeta base</span>
                  </div>
                  {videoFile && !localFilePath.trim() && (
                    <p className="text-[10px] text-amber-300/90 leading-snug">
                      ⚠️ Los navegadores web no entregan la ruta del disco por seguridad. Escribe arriba tu carpeta (ej. <span className="font-mono">C:\Videos\TikTok</span>) y se completará <span className="font-mono">...\{videoFile.name}</span> automáticamente en este y futuros videos.
                    </p>
                  )}
                </div>
              </div>

              {/* Account + Campaign */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
                    Cuenta de Red Social
                  </label>
                   <select
                    {...register('cuenta_id')}
                    onChange={(e) => {
                      const accId = e.target.value;
                      setValue('cuenta_id', accId);
                      if (accId) {
                        const matching =
                          campaigns.find(
                            (c) => c.activo && Array.isArray(c.cuentas_ids) && c.cuentas_ids.includes(accId)
                          ) ||
                          campaigns.find(
                            (c) => Array.isArray(c.cuentas_ids) && c.cuentas_ids.includes(accId)
                          );
                        if (matching) {
                          setValue('campana_id', matching.id);
                        }
                      }
                    }}
                    className="w-full rounded-xl px-3 py-2 text-xs text-white bg-[#121111] border border-white/10 focus:border-orange-500/60 outline-none"
                  >
                    <option value="" className="bg-[#161414]">
                      Seleccionar cuenta...
                    </option>
                    {filteredAccounts
                      .map((a) => {
                        const stat = accountQuotaStats.find((s) => s.id === a.id);
                        const suffix = stat
                          ? stat.missing > 0
                            ? ` — ⚠️ Faltan ${stat.missing} (${stat.count}/${stat.target})`
                            : ` — ✅ Meta cumplida (${stat.count}/${stat.target})`
                          : '';
                        return (
                          <option key={a.id} value={a.id} className="bg-[#161414]">
                            @{a.username} ({a.plataforma}){suffix}
                          </option>
                        );
                      })}
                    {selectedCampanaId && filteredAccounts.length === 0 && (
                      <option value="" disabled className="bg-[#161414] text-red-400">
                        Sin cuentas enlazadas a esta campaña
                      </option>
                    )}
                  </select>
                  {errors.cuenta_id && (
                    <p className="text-red-400 text-[10px] mt-1">{errors.cuenta_id.message}</p>
                  )}
                </div>

                <div>
                  <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
                    Campaña / Reglas
                  </label>
                  <select
                    {...register('campana_id', {
                      onChange: (e) => {
                        const newCampId = e.target.value;
                        if (newCampId) {
                          const targetCamp = campaigns.find((c) => c.id === newCampId);
                          const campAccountIds = Array.isArray(targetCamp?.cuentas_ids) ? targetCamp.cuentas_ids : [];
                          if (selectedCuentaId) {
                            const isAccountInCamp = accounts.some(
                              (a) =>
                                a.id === selectedCuentaId &&
                                (campAccountIds.includes(a.id) ||
                                 campAccountIds.includes(a.username) ||
                                 campAccountIds.includes(`@${a.username}`))
                            );
                            if (!isAccountInCamp) {
                              setValue('cuenta_id', '');
                            }
                          }
                        }
                      },
                    })}
                    className="w-full rounded-xl px-3 py-2 text-xs text-white bg-[#121111] border border-white/10 focus:border-orange-500/60 outline-none"
                  >
                    <option value="" className="bg-[#161414]">
                      Seleccionar campaña...
                    </option>
                    {campaigns
                      .filter((c) => c.activo)
                      .map((c) => (
                        <option key={c.id} value={c.id} className="bg-[#161414]">
                          {c.nombre}
                        </option>
                      ))}
                  </select>
                  {errors.campana_id && (
                    <p className="text-red-400 text-[10px] mt-1">{errors.campana_id.message}</p>
                  )}
                </div>
              </div>

              {/* ── Tarjeta de Videos del día — FUERA del contenedor principal ── */}
              {/* Se renderiza fuera del scroll principal como un aviso flotante */}


              {/* Date + Time — Componentes custom coherentes con el diseño de la app */}
              <div className="grid grid-cols-2 gap-3">
                <DatePicker
                  label="Fecha Programada"
                  value={watch('fecha')}
                  onChange={(v) => setValue('fecha', v, { shouldValidate: true })}
                  error={errors.fecha?.message}
                />

                <TimePicker
                  label="Hora de Envío"
                  value={watch('hora')}
                  onChange={(v) => {
                    hasUserEditedTimeRef.current = true;
                    setAutoSlotInfo(null);
                    setValue('hora', v, { shouldValidate: true });
                  }}
                  onSetNow={() => {
                    hasUserEditedTimeRef.current = true;
                    setAutoSlotInfo(null);
                    setValue('hora', format(new Date(), 'HH:mm'), { shouldValidate: true });
                  }}
                  error={errors.hora?.message}
                />
              </div>
              {autoSlotInfo && (
                <p className="text-[10px] text-orange-300/90 -mt-1.5 flex items-center gap-1">
                  <Clock size={10} className="text-orange-400 shrink-0" />
                  <span>
                    {autoSlotInfo.isFirstOfDay
                      ? `Horario automático: 1ª publicación del día (${autoSlotInfo.time})`
                      : `Horario automático: +${slotConfig.intervalHours}h tras la última publicación del día (${autoSlotInfo.time})`}
                  </span>
                </p>
              )}

              {/* Description — auto-expandible hasta 150px */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-[var(--text-secondary)]">
                    Descripción / Copy
                  </label>
                  <button
                    type="button"
                    onClick={handleGenerateAI}
                    disabled={generatingAI || extractingAudio}
                    className="flex items-center gap-1 text-[10px] font-semibold px-2.5 py-1 rounded-lg bg-gradient-to-r from-orange-500/20 to-orange-600/20 border border-orange-500/30 text-orange-400 hover:from-orange-500/30 hover:to-orange-600/30 transition-all disabled:opacity-50"
                  >
                    {generatingAI || extractingAudio ? (
                      <RefreshCw size={10} className="animate-spin" />
                    ) : (
                      <Sparkles size={10} />
                    )}
                    <span>
                      {extractingAudio
                        ? 'Escuchando video...'
                        : generatingAI
                        ? 'Analizando...'
                        : extractedAudio
                        ? 'Regenerar con IA 🎙️✨'
                        : 'Generar con IA ✨'}
                    </span>
                  </button>
                </div>
                <AutoResizeTextarea
                  {...register('descripcion')}
                  value={watch('descripcion')}
                  minHeight={76}
                  maxHeight={320}
                  placeholder="El copy se generará respetando las reglas de la campaña y la red social seleccionada..."
                  className="rounded-xl p-3 text-xs text-white border border-white/10 focus:border-orange-500/60 outline-none bg-[#121111] leading-relaxed placeholder:text-[var(--text-muted)]"
                />
                {aiFeedback && (
                  <p className="text-[10px] text-orange-300 mt-1 leading-snug">{aiFeedback}</p>
                )}

                {/* Subtítulos y Diálogo extraídos en JSON */}
                {extractedSubtitles && (
                  <div className="mt-2.5 p-3 rounded-xl bg-orange-950/20 border border-orange-500/30 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-orange-300 font-bold text-[11px]">
                        <FileText size={13} className="text-orange-400" />
                        <span>Subtítulos y Diálogo Extraídos en JSON</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowSubtitlesJson(!showSubtitlesJson)}
                        className="text-[10px] font-semibold text-orange-400 hover:text-white underline"
                      >
                        {showSubtitlesJson ? 'Ocultar JSON' : 'Ver JSON'}
                      </button>
                    </div>

                    {extractedSubtitles.gancho_inicial && (
                      <div className="p-2 rounded-lg bg-black/40 border border-orange-500/20 text-[11px]">
                        <span className="text-[9px] text-orange-400 font-bold uppercase tracking-wider block">
                          Gancho Inicial Detectado:
                        </span>
                        <p className="text-white italic mt-0.5">"{extractedSubtitles.gancho_inicial}"</p>
                      </div>
                    )}

                    {extractedSubtitles.tema_principal && (
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        <b className="text-orange-300">Tema:</b> {extractedSubtitles.tema_principal}
                      </p>
                    )}

                    {showSubtitlesJson && (
                      <pre className="text-[10px] font-mono text-orange-200 bg-black/70 p-2.5 rounded-lg overflow-x-auto max-h-36 overflow-y-auto border border-orange-500/20">
                        {JSON.stringify(extractedSubtitles, null, 2)}
                      </pre>
                    )}
                  </div>
                )}

                {errors.descripcion && (
                  <p className="text-red-400 text-[10px] mt-1">{errors.descripcion.message}</p>
                )}
              </div>

              {/* Auto reprogramación */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-white/[0.02] border border-white/10">
                <div>
                  <p className="text-xs font-semibold text-white">Auto-reprogramación</p>
                  <p className="text-[10px] text-[var(--text-muted)]">
                    Reintentar al día siguiente a la misma hora en caso de error de red
                  </p>
                </div>
                <input
                  type="checkbox"
                  {...register('auto_reprogramacion')}
                  className="rounded accent-orange-500 w-4 h-4 cursor-pointer"
                />
              </div>

            </form>

            {/* ── Footer de Configurar Publicación ── */}
            <div className="px-5 py-3 border-t border-white/[0.08] bg-[#161414] space-y-2.5 shrink-0">
              {/* Tarjeta de Videos del día (si hay cuenta seleccionada) */}
              {selectedAccountStat && (
                <div
                  className="p-2.5 rounded-xl border border-orange-500/30 bg-gradient-to-r from-orange-950/25 via-[#1e1b1b] to-[#161414] text-xs space-y-1.5 transition-all"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0">
                      <div
                        className={cn(
                          'w-6 h-6 rounded-lg border flex items-center justify-center shrink-0',
                          selectedAccountStat.missing > 0
                            ? 'bg-amber-500/15 border-amber-500/25 text-amber-400'
                            : 'bg-orange-500/15 border-orange-500/25 text-orange-400'
                        )}
                      >
                        {getPlatformIcon(selectedAccountStat.account.plataforma)}
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-[11px] font-bold text-white truncate">
                          Videos del día para @{selectedAccountStat.account.username}
                          <span className="text-[10px] font-normal text-slate-400 ml-1">
                            ({format(targetDateObj, "d 'de' MMMM", { locale: es })})
                          </span>
                        </h4>
                        <p className="text-[10px] text-[var(--text-muted)] truncate">
                          {selectedAccountStat.missing > 0
                            ? `⚠️ Faltan ${selectedAccountStat.missing} video(s) para la meta diaria.`
                            : '🎉 ¡Meta completada para este día!'}
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0 flex items-center gap-2">
                      <span className={cn('text-xs font-mono font-bold', selectedAccountStat.missing > 0 ? 'text-amber-400' : 'text-orange-400')}>
                        {selectedAccountStat.count} / {selectedAccountStat.target} videos
                      </span>
                      <span className={cn('text-[9px] font-semibold px-2 py-0.5 rounded-full border', selectedAccountStat.missing > 0 ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' : 'bg-orange-500/15 text-orange-400 border-orange-500/30')}>
                        {selectedAccountStat.missing > 0 ? `Faltan ${selectedAccountStat.missing}` : 'Meta lista'}
                      </span>
                    </div>
                  </div>
                  <div className="space-y-0.5">
                    <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-500 bg-gradient-to-r from-orange-500 to-amber-500"
                        style={{ width: `${Math.min(100, Math.round((selectedAccountStat.count / (selectedAccountStat.target || 1)) * 100))}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[9px] text-slate-500">
                      <span>{selectedAccountStat.count} programado{selectedAccountStat.count !== 1 ? 's' : ''} este día</span>
                      <span>Meta: {selectedAccountStat.target} videos diarios</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Botón Cancelar y Botón Programar Video */}
              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={handleAttemptClose}
                  disabled={uploadingDrive}
                  className="px-4 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs text-[var(--text-muted)] hover:text-white transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  form="schedule-modal-form"
                  disabled={uploadingDrive || isScheduling}
                  className="px-6 py-2 rounded-xl btn-gradient text-xs font-bold shadow-lg shadow-orange-500/20 active:scale-95 transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  {isScheduling ? (
                    <>
                      <Loader2 size={13} className="animate-spin" />
                      <span>Programando video...</span>
                    </>
                  ) : uploadingDrive ? (
                    <>
                      <Loader2 size={13} className="animate-spin" />
                      <span>Subiendo a Drive ({uploadProgress}%)...</span>
                    </>
                  ) : (
                    <span>Programar Video</span>
                  )}
                </button>
              </div>
            </div>
          </motion.div>

          {/* Modal de confirmación si hay un video listo para subir a Drive */}
          <AnimatePresence>
            {showConfirmDiscard && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/85"
                onClick={(e) => e.stopPropagation()}
              >
                <motion.div
                  initial={{ scale: 0.94, opacity: 0, y: 10 }}
                  animate={{ scale: 1, opacity: 1, y: 0 }}
                  exit={{ scale: 0.94, opacity: 0, y: 10 }}
                  transition={{ duration: 0.16, ease: 'easeOut' }}
                  className="w-full max-w-md rounded-2xl bg-[#161414] border border-amber-500/40 p-5 shadow-2xl space-y-4 will-change-transform"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-start gap-3.5">
                    <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0 mt-0.5">
                      <AlertTriangle size={20} />
                    </div>
                    <div className="space-y-1.5 flex-1 min-w-0">
                      <h3 className="text-sm font-bold text-white">¿Cancelar la programación?</h3>
                      <p className="text-xs text-slate-300 leading-relaxed">
                        Tienes un video cargado listo para programar y subir a Drive:
                      </p>
                      <div className="p-2 rounded-lg bg-black/40 border border-white/10 flex items-center gap-2">
                        <FileVideo size={14} className="text-orange-400 shrink-0" />
                        <span className="text-xs font-semibold text-white truncate">
                          {videoFile?.name}
                        </span>
                      </div>
                      <p className="text-[11px] text-amber-300/90 leading-tight">
                        Si cancelas ahora, se cerrará esta ventana y se descartarán los datos y el video seleccionado.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/[0.08]">
                    <button
                      type="button"
                      onClick={() => setShowConfirmDiscard(false)}
                      className="px-4 py-2 rounded-xl bg-white/[0.05] hover:bg-white/10 border border-white/10 text-xs text-slate-200 hover:text-white font-medium transition-colors cursor-pointer"
                    >
                      Continuar editando
                    </button>
                    <button
                      type="button"
                      onClick={handleForceDiscardAndClose}
                      className="px-4 py-2 rounded-xl bg-red-500/25 hover:bg-red-500/35 border border-red-500/40 text-xs text-red-200 font-bold transition-all cursor-pointer flex items-center gap-1.5"
                    >
                      <Trash2 size={13} />
                      <span>Sí, cancelar programación</span>
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
  );
}

/**
 * Componente contenedor exportado:
 * Se suscribe ÚNICAMENTE al booleano isScheduleModalOpen.
 * Cuando el modal está cerrado, NO monta ScheduleModalDialog, garantizando CERO consumo de CPU en reposo.
 */
export function ScheduleModal() {
  const isScheduleModalOpen = useAppStore((s) => s.isScheduleModalOpen);

  return (
    <AnimatePresence mode="wait">
      {isScheduleModalOpen && <ScheduleModalDialog key="schedule-modal-dialog" />}
    </AnimatePresence>
  );
}
