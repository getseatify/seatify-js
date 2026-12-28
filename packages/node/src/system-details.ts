import { currentSystem } from "./system.ts";

export interface SystemDetailsOptions {
  /**
   * Stops the client from sending the platform, the version of the operating system and the
   * architecture of the processor.
   */
  omitPlatform?: boolean | undefined;

  /** Sends the model of the device, such as "Mac15,3" or "XPS 15 9530". The default is `false`. */
  includeModel?: boolean | undefined;

  /**
   * Sends the preferred language of the user as a language tag, such as "de-DE". The default is
   * `false`.
   */
  includeLocale?: boolean | undefined;
}

export interface SystemDetails {
  platform?: string | undefined;
  platformVersion?: string | undefined;
  arch?: string | undefined;
  model?: string | undefined;
  locale?: string | undefined;
}

export async function readSystemDetails(options: SystemDetailsOptions): Promise<SystemDetails> {
  const system = currentSystem();
  const omitted = Promise.resolve(undefined);

  const [platformVersion, arch, model, locale] = await Promise.all([
    options.omitPlatform ? omitted : detail(system.readPlatformVersion()),
    options.omitPlatform ? omitted : detail(system.readArchitecture()),
    options.includeModel ? detail(system.readModel()) : omitted,
    options.includeLocale ? detail(system.readLocale()) : omitted,
  ]);

  return {
    platform: options.omitPlatform ? undefined : system.platform,
    platformVersion,
    arch,
    model,
    locale,
  };
}

// A detail that cannot be read must not make a request fail.
async function detail(value: Promise<string>): Promise<string | undefined> {
  try {
    return (await value).trim() || undefined;
  } catch {
    return undefined;
  }
}
