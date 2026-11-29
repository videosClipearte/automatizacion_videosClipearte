// src/lib/services/geminiService.ts
import { VideoAnalysisPayload } from './videoCompressorService';

export interface GeminiConfig {
  apiKey: string;
  model: string;
  systemPrompt: string;
  temperature: number;
}

export interface ExtractedSubtitlesJson {
  gancho_inicial?: string;
  subtitulos_detectados?: string[];
  tema_principal?: string;
  llamado_a_la_accion?: string;
  [key: string]: any;
}

export interface GeminiAnalysisResult {
  success: boolean;
  text: string;
  youtubeTitle?: string;
  subtitlesJson?: ExtractedSubtitlesJson | null;
  usedModel?: string;
  error?: string;
}

const STORAGE_KEY = 'autopublish_gemini_config';

export function getStoredGeminiConfig(): GeminiConfig {
  if (typeof window !== 'undefined') {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      try { return JSON.parse(raw); } catch {}
    }
  }
  return {
    apiKey: '',
    model: 'gemini-flash-lite-latest',
    systemPrompt: 'Actua como un experto en copywriting para redes sociales. Genera descripciones dinamicas, juveniles y llamativas con hashtags de tendencia.',
    temperature: 0.7,
  };
}

export function saveStoredGeminiConfig(config: GeminiConfig): void {
  if (typeof window !== 'undefined') {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  }
}

// Mapa de modelos retirados o alias -> modelo oficial activo
const RETIRED_MODEL_MAP: Record<string, string> = {
  'gemini-1.5-flash':                    'gemini-flash-lite-latest',
  'gemini-1.5-flash-latest':             'gemini-flash-lite-latest',
  'gemini-1.5-pro':                      'gemini-flash-lite-latest',
  'gemini-1.5-pro-latest':               'gemini-flash-lite-latest',
  'gemini-pro':                          'gemini-flash-lite-latest',
  'gemini-2.0-flash':                    'gemini-flash-lite-latest',
  'gemini-2.0-flash-lite':               'gemini-flash-lite-latest',
  'gemini-2.0-flash-latest':             'gemini-flash-lite-latest',
  'gemini-2.0-flash-lite-preview-02-05': 'gemini-flash-lite-latest',
  'gemini-3.8-flash':                    'gemini-flash-lite-latest',
  'gemini-3.5-flash':                    'gemini-flash-lite-latest',
  'gemini-3.5-flash-lite':               'gemini-flash-lite-latest',
};

/**
 * Parsea una cadena de hashtags de campaña (separados por espacios o comas) en una lista limpia con `#`,
 * preservando el orden y deduplicando sin distinguir mayúsculas/minúsculas.
 */
export function parseHashtagsList(raw?: string): string[] {
  if (!raw) return [];
  const tokens = raw
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => (t.startsWith('#') ? t : `#${t.replace(/^#+/, '')}`))
    .filter((t) => t.length > 1 && /^#[\p{L}\p{N}_]+$/u.test(t));

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const tag of tokens) {
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(tag);
    }
  }
  return unique;
}

/**
 * Construye la descripción final garantizando el orden exacto:
 * [descripción hecha por IA con sus reglas]
 * [hashtags obligatorios pegados por la app] [hashtags decididos por la IA]
 */
export function assembleDescriptionWithCampaignHashtags(
  aiRawText: string,
  mandatoryHashtagsRaw?: string,
  _platform?: string
): string {
  const mandatoryList = parseHashtagsList(mandatoryHashtagsRaw);
  const mandatoryLower = new Set(mandatoryList.map((t) => t.toLowerCase()));

  const lines = (aiRawText || '').replace(/\r\n/g, '\n').trim().split('\n');

  // Extraer líneas finales compuestas únicamente por hashtags
  const extractedTrailingTags: string[] = [];
  while (lines.length > 0) {
    const lastLine = lines[lines.length - 1].trim();
    if (!lastLine) {
      lines.pop();
      continue;
    }
    const lineTokens = lastLine.split(/[\s,]+/).filter(Boolean);
    const isHashtagOnlyLine =
      lineTokens.length > 0 && lineTokens.every((tok) => /^#[\p{L}\p{N}_]+$/u.test(tok));
    if (isHashtagOnlyLine) {
      extractedTrailingTags.unshift(...lineTokens);
      lines.pop();
    } else {
      break;
    }
  }

  // También revisar si la última línea de texto tiene hashtags pegados al final
  if (lines.length > 0) {
    let lastTextLine = lines[lines.length - 1].trimEnd();
    const inlineEndTags: string[] = [];
    while (true) {
      const match = lastTextLine.match(/(?:^|\s)(#[\p{L}\p{N}_]+)$/u);
      if (!match) break;
      inlineEndTags.unshift(match[1]);
      lastTextLine = lastTextLine.slice(0, lastTextLine.length - match[0].length).trimEnd();
    }
    if (inlineEndTags.length > 0) {
      extractedTrailingTags.unshift(...inlineEndTags);
      if (lastTextLine) {
        lines[lines.length - 1] = lastTextLine;
      } else {
        lines.pop();
      }
    }
  }

  // Filtrar hashtags de la IA excluyendo cualquier duplicado de los obligatorios de campaña
  const aiSeen = new Set<string>();
  const aiOnlyList: string[] = [];
  for (const tag of extractedTrailingTags) {
    const lower = tag.toLowerCase();
    if (!mandatoryLower.has(lower) && !aiSeen.has(lower)) {
      aiSeen.add(lower);
      aiOnlyList.push(tag);
    }
  }

  const cleanBody = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const finalHashtagLine = [...mandatoryList, ...aiOnlyList].join(' ').trim();

  if (cleanBody && finalHashtagLine) {
    return `${cleanBody}\n${finalHashtagLine}`;
  }
  return cleanBody || finalHashtagLine;
}

/**
 * Limpia el texto devuelto por Gemini de JSON, bloques de codigo o encabezados.
 */
function cleanCopyText(raw: string): string {
  return raw
    .replace(/```json[\s\S]*?```/gi, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^\s*\{[\s\S]*?\}\s*\n?/gm, '')
    .replace(/^---COPY---\s*/gm, '')
    .replace(/^---+\s*DESCRIPCI[OÓ]N\s*---+\s*/gim, '')
    .replace(/^\s*\*{0,2}(?:T[IÍ]TULO[_\s]*SHORT|T[IÍ]TULO\s+DE\s+YOUTUBE)\*{0,2}\s*:\s*[^\n]+\n*/gim, '')
    .replace(/^\s*"?(gancho_inicial|subtitulos_detectados|tema_principal|llamado_a_la_accion)"?\s*[:\[{].*/gim, '')
    .replace(/^\s*\*{0,2}(Descripci[oó]n|Copy|Resultado|Respuesta)\*{0,2}\s*:\s*/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Limpia el título generado para un Short de YouTube.
 */
function cleanYouTubeTitle(rawTitle: string): string {
  return rawTitle
    .replace(/^["'«“]+|["'»”]+$/g, '')
    .replace(/^\*+|\*+$/g, '')
    .replace(/\s*#shorts\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90)
    .trim();
}

/**
 * Extrae el título para YouTube Short (si fue solicitado) y el texto limpio de la descripción.
 */
function parseGeminiResponse(raw: string): { text: string; youtubeTitle?: string } {
  let working = raw
    .replace(/```json[\s\S]*?```/gi, '')
    .replace(/```[\s\S]*?```/g, '')
    .trim();

  let youtubeTitle: string | undefined;

  // Caso 1: Formato con TITULO_SHORT y delimitador ---DESCRIPCION--- o DESCRIPCION:
  const delimiterMatch = working.match(
    /(?:^|\n)\s*\*{0,2}(?:T[IÍ]TULO[_\s]*SHORT|T[IÍ]TULO\s+DE\s+YOUTUBE|T[IÍ]TULO\s+PARA\s+YOUTUBE|T[IÍ]TULO)\*{0,2}\s*:\s*([^\n]+)\s*\n+\s*(?:---+\s*DESCRIPCI[OÓ]N\s*---+|\*{0,2}DESCRIPCI[OÓ]N\*{0,2}\s*:?)\s*\n*([\s\S]*)/i
  );

  if (delimiterMatch) {
    youtubeTitle = cleanYouTubeTitle(delimiterMatch[1]);
    working = delimiterMatch[2];
  } else {
    // Caso 2: Primera línea con TITULO_SHORT: seguida de la descripción
    const titleLineMatch = working.match(
      /^\s*\*{0,2}(?:T[IÍ]TULO[_\s]*SHORT|T[IÍ]TULO\s+DE\s+YOUTUBE|T[IÍ]TULO\s+PARA\s+YOUTUBE)\*{0,2}\s*:\s*([^\n]+)\n+([\s\S]*)/i
    );
    if (titleLineMatch) {
      youtubeTitle = cleanYouTubeTitle(titleLineMatch[1]);
      working = titleLineMatch[2].replace(/^\s*(?:---+\s*DESCRIPCI[OÓ]N\s*---+|\*{0,2}DESCRIPCI[OÓ]N\*{0,2}\s*:?)\s*\n*/i, '');
    }
  }

  const cleaned = cleanCopyText(working);
  return {
    text: cleaned,
    ...(youtubeTitle ? { youtubeTitle } : {}),
  };
}

/**
 * Extrae el texto útil de una respuesta de Gemini ignorando bloques internos de pensamiento (`thought: true`).
 */
function extractCandidateText(responseJson: any): string {
  const parts = responseJson?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p: any) => !p?.thought && typeof p?.text === 'string')
    .map((p: any) => p.text)
    .join('\n')
    .trim();
}

/**
 * Obtiene la lista de modelos disponibles para esta API key.
 */
async function listAvailableModels(apiKey: string): Promise<string[]> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}&pageSize=50`,
      { headers: { 'Content-Type': 'application/json' } }
    );
    if (!res.ok) return [];
    const json = await res.json();
    const models: string[] = (json.models ?? [])
      .filter((m: any) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent')
      )
      .map((m: any) => (m.name as string).replace('models/', ''));
    return models;
  } catch {
    return [];
  }
}

/**
 * Ejecuta una peticion directa a Google Gemini API.
 * Prueba el modelo configurado, luego descubre dinamicamente los disponibles.
 */
async function callGoogleGeminiDirect(
  apiKey: string,
  modelName: string,
  body: any
): Promise<GeminiAnalysisResult> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return {
      success: false,
      text: '',
      error: 'La API Key de Gemini es obligatoria. Ingresala en Settings -> Integraciones.',
    };
  }

  const rawModel = (modelName || 'gemini-flash-lite-latest').replace(/^models\//, '').trim();
  const resolvedModel = RETIRED_MODEL_MAP[rawModel] ?? rawModel;

  const KNOWN_MODELS = [
    'gemini-flash-lite-latest',
    'gemini-flash-latest',
    resolvedModel,
    'gemini-3.1-flash-lite',
    'gemini-3.6-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
  ];

  const modelsToTry: string[] = [];
  for (const m of KNOWN_MODELS) {
    if (m && !modelsToTry.includes(m)) modelsToTry.push(m);
  }

  const apiVersions = ['v1beta'];
  let lastErrorMessage = '';
  let allModelsNotFound = true;

  for (const currentModel of modelsToTry) {
    for (const apiVersion of apiVersions) {
      const endpoint = `https://generativelanguage.googleapis.com/${apiVersion}/models/${currentModel}:generateContent?key=${cleanKey}`;
      
      // Hasta 2 intentos por endpoint/modelo para sobrellevar micro-cortes o rate-limits temporales
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });

          let responseJson: any = null;
          try { responseJson = JSON.parse(await response.text()); } catch (e: any) {
            lastErrorMessage = `Respuesta no valida de la API (${response.status})`;
            if (attempt === 1) {
              await new Promise((r) => setTimeout(r, 1000));
              continue;
            }
            continue;
          }

          if (response.ok) {
            const candidateText = extractCandidateText(responseJson);
            if (candidateText) {
              const parsed = parseGeminiResponse(candidateText);
              if (parsed.text && parsed.text.trim().length > 0) {
                return {
                  success: true,
                  text: parsed.text,
                  youtubeTitle: parsed.youtubeTitle,
                  usedModel: currentModel,
                };
              }
              lastErrorMessage = 'La IA devolvió una descripción vacía tras limpiar el formato';
              console.warn(`[Gemini] ${currentModel}: respuesta vacía tras parsear, probando siguiente...`);
              continue;
            } else {
              lastErrorMessage = 'La IA no devolvió texto en la respuesta';
              continue;
            }
          }

          const errMsg = responseJson?.error?.message || `Error HTTP ${response.status}`;

          if (response.status === 403 || (response.status === 400 && errMsg.toLowerCase().includes('api key not valid'))) {
            return {
              success: false,
              text: '',
              error: 'Clave API de Gemini invalida. Genera una nueva en aistudio.google.com/app/apikey.',
            };
          }

          const isNotFound = response.status === 404 || errMsg.toLowerCase().includes('not found') || errMsg.toLowerCase().includes('no longer available');
          if (!isNotFound) allModelsNotFound = false;

          lastErrorMessage = errMsg;

          // Si es 429 (rate limit) o 500/503 (servidor saturado), reintentar automáticamente con pausa
          if ((response.status === 429 || response.status >= 500) && attempt === 1) {
            console.warn(`[Gemini] Error transitorio (${response.status}) en ${currentModel}. Reintentando automáticamente en 1.5s...`);
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }

          console.warn(`[Gemini] ${currentModel} (${apiVersion}): ${errMsg.slice(0, 120)}`);
          break; // Pasar al siguiente si no fue error transitorio
        } catch (err: any) {
          lastErrorMessage = err?.message || 'Error de conexion';
          if (attempt === 1) {
            console.warn(`[Gemini] Excepción de conexión en ${currentModel}. Reintentando automáticamente...`);
            await new Promise((r) => setTimeout(r, 1200));
            continue;
          }
          console.warn(`[Gemini] ${currentModel} (${apiVersion}) excepcion: ${lastErrorMessage}`);
        }
      }
    }
  }

  if (allModelsNotFound) {
    console.warn('[Gemini] Todos los modelos conocidos fallaron. Consultando lista dinamica...');
    const availableModels = await listAvailableModels(cleanKey);
    const flashModels = availableModels.filter(m => m.includes('flash') || m.includes('lite'));
    const dynamicList = flashModels.length > 0 ? flashModels : availableModels.slice(0, 3);

    for (const currentModel of dynamicList) {
      if (modelsToTry.includes(currentModel)) continue;
      for (const apiVersion of ['v1beta', 'v1']) {
        const endpoint = `https://generativelanguage.googleapis.com/${apiVersion}/models/${currentModel}:generateContent?key=${cleanKey}`;
        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          let responseJson: any = null;
          try { responseJson = JSON.parse(await response.text()); } catch { continue; }
          if (response.ok) {
            const candidateText = extractCandidateText(responseJson);
            if (candidateText) {
              const parsed = parseGeminiResponse(candidateText);
              if (parsed.text && parsed.text.trim().length > 0) {
                return {
                  success: true,
                  text: parsed.text,
                  youtubeTitle: parsed.youtubeTitle,
                  usedModel: currentModel,
                };
              }
              lastErrorMessage = 'La IA devolvió una descripción vacía tras limpiar el formato';
              console.warn(`[Gemini] ${currentModel}: respuesta vacía tras parsear, probando siguiente...`);
              continue;
            } else {
              lastErrorMessage = 'La IA no devolvió texto en la respuesta';
              continue;
            }
          }
          const errMsg = responseJson?.error?.message || `Error HTTP ${response.status}`;
          lastErrorMessage = errMsg;
        } catch (err: any) {
          lastErrorMessage = err?.message || 'Error de conexion';
        }
      }
    }

    if (dynamicList.length === 0) {
      lastErrorMessage = 'No se encontraron modelos disponibles para tu API Key. Verifica los permisos en aistudio.google.com.';
    }
  }

  return {
    success: false,
    text: '',
    error: `Error Gemini (${resolvedModel}): ${lastErrorMessage || 'Ningun modelo respondio. Verifica tu API Key en aistudio.google.com.'}`,
  };
}

/**
 * Genera copy textual estandar (sin video) con Gemini.
 * Incluye reintentos automáticos si ocurre un error transitorio.
 */
export async function generateWithGemini(
  apiKey: string,
  model: string = 'gemini-flash-lite-latest',
  userPrompt: string,
  systemInstruction?: string,
  temperature: number = 0.7,
  maxRetries: number = 2
): Promise<GeminiAnalysisResult> {
  const targetModel = model && model.trim() ? model : 'gemini-flash-lite-latest';
  const body: any = {
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: { temperature, maxOutputTokens: 1024 },
  };
  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  let result: GeminiAnalysisResult = { success: false, text: '' };
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    result = await callGoogleGeminiDirect(apiKey, targetModel, body);
    if (result.success && result.text) return result;
    
    // Si la clave es inválida, no reintentar inútilmente
    if (result.error && (result.error.toLowerCase().includes('invalida') || result.error.toLowerCase().includes('obligatoria'))) {
      return result;
    }

    if (attempt <= maxRetries) {
      console.warn(`[Gemini] Intento ${attempt} falló (${result.error}). Reintentando automáticamente en ${(attempt * 1.5).toFixed(1)}s...`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }

  return result;
}

/**
 * NUEVO (rapido): Envia el audio del video a Gemini.
 * Gemini transcribe el habla y genera la descripcion con las reglas de campana
 * en UNA SOLA llamada API.
 * Incluye reintentos automáticos si la IA falla.
 */
export async function generateDescriptionFromAudio(
  apiKey: string,
  model: string = 'gemini-flash-lite-latest',
  audioBase64: string,
  audioMimeType: string,
  videoTitle: string,
  campaignRules: string,
  platform: string,
  hashtags: string,
  systemInstruction?: string,
  temperature: number = 0.7,
  maxRetries: number = 2
): Promise<GeminiAnalysisResult> {
  const targetModel = model && model.trim() ? model : 'gemini-flash-lite-latest';
  const isYouTube = platform.toLowerCase() === 'youtube';

  const userPrompt = isYouTube
    ? `Escucha el audio de este video (referencia de archivo: "${videoTitle}").

1. Identifica el diálogo, tema central o lo que ocurre en el video.
2. Crea un TÍTULO PARA EL SHORT DE YOUTUBE (TITULO_SHORT) directamente relacionado con el video y con las características de un título exitoso de YouTube Shorts (gancho atractivo o curiosidad inmediata, claro, impactante, natural, optimizado para retención y CTR, de entre 35 y 80 caracteres). No uses el nombre técnico del archivo.
3. Usando el contenido del video como contexto, redacta la DESCRIPCIÓN final para publicar en YOUTUBE SHORTS.

REGLAS OBLIGATORIAS DE CAMPAÑA:
${campaignRules}

REGLA DE HASHTAGS:
- NO escribas los hashtags obligatorios de campaña (${hashtags}); la aplicación los insertará automáticamente primero.
- Al final de la descripción, en una línea aparte, agrega únicamente 2 o 3 hashtags adicionales relevantes al tema del video (por ejemplo #shorts).

FORMATO DE RESPUESTA OBLIGATORIO (respeta exactamente estas dos secciones y nunca dejes la descripción vacía):
TITULO_SHORT: [Escribe aquí únicamente el título para el Short de YouTube, sin comillas]
---DESCRIPCION---
[Escribe aquí el texto completo de la descripción lista para publicar con emojis y tus 2-3 hashtags al final]`.trim()
    : `Escucha el audio de este video titulado "${videoTitle}".

1. Identifica el dialogo o subtitulos hablados (maximo 3 lineas de contexto).
2. Usando esa transcripcion como contexto, redacta la descripcion final para publicar en ${platform.toUpperCase()}.

REGLAS OBLIGATORIAS DE CAMPANA:
${campaignRules}

REGLA DE HASHTAGS:
- NO escribas los hashtags obligatorios de campaña (${hashtags}); la aplicación los insertará automáticamente primero.
- Al final de la descripción, en una línea aparte, agrega únicamente de 2 a 4 hashtags adicionales relevantes al tema y a ${platform.toUpperCase()}.

FORMATO DE RESPUESTA:
Devuelve UNICAMENTE el texto de la descripcion lista para publicar (nunca vacía).
Usa emojis apropiados para ${platform.toUpperCase()}.
NO pongas "Transcripcion:", "Descripcion:", JSON, ni bloques de codigo.
NO pongas comillas al inicio o al final.`.trim();

  const body: any = {
    contents: [{
      role: 'user',
      parts: [
        { inline_data: { mime_type: audioMimeType, data: audioBase64 } },
        { text: userPrompt },
      ],
    }],
    generationConfig: { temperature, maxOutputTokens: 1024 },
  };

  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  let result: GeminiAnalysisResult = { success: false, text: '' };
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    result = await callGoogleGeminiDirect(apiKey, targetModel, body);
    if (result.success && result.text) return result;

    if (result.error && (result.error.toLowerCase().includes('invalida') || result.error.toLowerCase().includes('obligatoria'))) {
      return result;
    }

    if (attempt <= maxRetries) {
      console.warn(`[Gemini Audio] Intento ${attempt} falló (${result.error}). Reintentando automáticamente en ${(attempt * 1.5).toFixed(1)}s...`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }

  // Si falló con el audio (por formato o timeout), intentar generación directa de texto con las reglas de campaña
  if (!result.success) {
    console.warn('[Gemini Audio] Análisis de audio falló, generando copy directamente con título y reglas de campaña...');
    const fallbackPrompt = isYouTube
      ? `Vas a programar un video Short en YOUTUBE (referencia del video: "${videoTitle}").\n\n1. Crea un TÍTULO PARA EL SHORT DE YOUTUBE (TITULO_SHORT) atractivo, con gancho de curiosidad, conciso (máximo 80 caracteres) y relacionado con el video.\n2. Escribe la DESCRIPCIÓN optimizada para publicar en YOUTUBE.\n\nREGLAS OBLIGATORIAS DE CAMPAÑA:\n${campaignRules}\n\nREGLA DE HASHTAGS:\n- NO escribas los hashtags de campaña (${hashtags}); la app los pegará primero automáticamente.\n- Agrega 2 o 3 hashtags relevantes decididos por ti al final (ej. #shorts).\n\nFORMATO DE RESPUESTA OBLIGATORIO:\nTITULO_SHORT: [Aquí únicamente el título para el Short de YouTube, sin comillas]\n---DESCRIPCION---\n[Aquí la descripción completa lista para publicar con emojis y tus 2-3 hashtags al final]`
      : `Escribe una descripción optimizada para publicar en ${platform.toUpperCase()} sobre el video titulado "${videoTitle}".\n\nREGLAS OBLIGATORIAS DE CAMPAÑA:\n${campaignRules}\n\nREGLA DE HASHTAGS:\n- NO escribas los hashtags de campaña (${hashtags}); la app los pegará primero automáticamente.\n- Agrega de 2 a 4 hashtags relevantes decididos por ti al final.\n\nDevuelve ÚNICAMENTE el texto final listo para publicar con emojis y tus hashtags al final.`;
    return generateWithGemini(apiKey, targetModel, fallbackPrompt, systemInstruction, temperature, 1);
  }

  return result;
}

/**
 * LEGACY: Analiza fotogramas del video con Gemini Vision.
 * Fallback si el audio no esta disponible. Con reintentos automáticos.
 */
export async function generateDescriptionFromVideo(
  apiKey: string,
  model: string = 'gemini-flash-lite-latest',
  videoPayload: VideoAnalysisPayload,
  videoTitle: string,
  campaignRules: string,
  platform: string,
  hashtags: string,
  systemInstruction?: string,
  temperature: number = 0.7,
  maxRetries: number = 2
): Promise<GeminiAnalysisResult> {
  const targetModel = model && model.trim() ? model : 'gemini-flash-lite-latest';
  const imageParts: any[] = videoPayload.frames.map((frameBase64) => ({
    inline_data: { mime_type: 'image/jpeg', data: frameBase64 },
  }));

  const userPrompt = `Analiza los fotogramas del video titulado "${videoTitle}".
Escribe la descripcion para publicar en ${platform.toUpperCase()} siguiendo ESTAS REGLAS:
${campaignRules}
NO escribas los hashtags obligatorios de campaña (${hashtags}); la app los pegará primero automáticamente.
Al final agrega de 2 a 4 hashtags relevantes decididos por ti.
Devuelve UNICAMENTE el texto listo para publicar, sin encabezados, sin comillas, sin JSON.`.trim();

  imageParts.push({ text: userPrompt });

  const body: any = {
    contents: [{ role: 'user', parts: imageParts }],
    generationConfig: { temperature, maxOutputTokens: 1024 },
  };

  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  let result: GeminiAnalysisResult = { success: false, text: '' };
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    result = await callGoogleGeminiDirect(apiKey, targetModel, body);
    if (result.success && result.text) return result;

    if (result.error && (result.error.toLowerCase().includes('invalida') || result.error.toLowerCase().includes('obligatoria'))) {
      return result;
    }

    if (attempt <= maxRetries) {
      console.warn(`[Gemini Video] Intento ${attempt} falló (${result.error}). Reintentando automáticamente en ${(attempt * 1.5).toFixed(1)}s...`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }

  return result;
}
