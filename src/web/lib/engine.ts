/** Who prepared something, in owner words: the server's engine id ('rules', 'autopilot', 'ollama:llama3.1') is not for the screen. */
export const engineName = (engine: string, t: (key: string, vars?: Record<string, string | number>) => string): string =>
  engine === 'rules' || engine === 'autopilot' ? t(`common.engine.${engine}`) : t('common.engine.model', { model: engine.replace(/^ollama:/, '') })
