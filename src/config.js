export function requiredEnv(name) {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

function parseEmojiStyle(value) {
  const normalized = value?.trim().toLowerCase();

  if (!normalized) {
    return "light";
  }

  if (normalized === "off" || normalized === "light") {
    return normalized;
  }

  throw new Error("DISCORD_EMOJI_STYLE must be either 'off' or 'light'.");
}

function buildSystemInstruction(baseInstruction, emojiStyle) {
  if (emojiStyle === "off") {
    return baseInstruction;
  }

  return [
    baseInstruction,
    "",
    "Emoji guidance: You may occasionally use a single well-chosen emoji when it adds warmth, clarity, or scannability.",
    "Keep emoji usage sparse and natural.",
    "Most replies should use no emoji; some can use one, and only rarely two.",
    "Do not add emoji to every response, do not stack or repeat them, and skip emoji for sensitive or serious topics.",
  ].join("\n");
}

function integerEnv(name, fallback, min, max) {
  const value = process.env[name]?.trim();

  if (!value) {
    return fallback;
  }

  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }

  return number;
}

function snowflakeEnv(name, optional = false) {
  const value = optional ? process.env[name]?.trim() : requiredEnv(name);

  if (!value) {
    return undefined;
  }

  if (!/^\d{17,20}$/.test(value)) {
    throw new Error(`${name} must be a Discord ID.`);
  }

  return value;
}

export function loadConfig() {
  const publicKey = requiredEnv("DISCORD_PUBLIC_KEY");

  if (!/^[\da-f]{64}$/i.test(publicKey)) {
    throw new Error("DISCORD_PUBLIC_KEY must be the hex public key from the Discord Developer Portal.");
  }

  const reasoningEffort = process.env.OPENAI_REASONING_EFFORT?.trim() || "medium";
  if (!["none", "low", "medium", "high", "xhigh", "max"].includes(reasoningEffort)) {
    throw new Error("OPENAI_REASONING_EFFORT must be none, low, medium, high, xhigh, or max.");
  }

  const baseInstruction =
    process.env.SYSTEM_INSTRUCTION?.trim() ||
    "You are a helpful Discord assistant. Keep answers concise, clear, and friendly.";
  const model = process.env.OPENAI_MODEL?.trim() || "gpt-6-luna";
  const modelName = model === "gpt-6-luna" ? "GPT-6 Luna (gpt-6-luna)" : model;
  const identity = `You are Radar, a Discord assistant powered by OpenAI model ${modelName}. If asked which model powers you, use this identity.`;

  const guildId = snowflakeEnv("DISCORD_GUILD_ID", true);
  const channelId = snowflakeEnv("DISCORD_CHANNEL_ID", true);
  if (!guildId && !channelId) {
    throw new Error("Set DISCORD_GUILD_ID or DISCORD_CHANNEL_ID to restrict AI commands.");
  }

  return {
    applicationId: snowflakeEnv("DISCORD_CLIENT_ID"),
    guildId,
    channelId,
    publicKey,
    discordToken: requiredEnv("DISCORD_TOKEN"),
    port: integerEnv("PORT", 3000, 1, 65535),
    openai: {
      apiKey: requiredEnv("OPENAI_API_KEY"),
      model,
      maxOutputTokens: integerEnv("OPENAI_MAX_OUTPUT_TOKENS", 4096, 16, 128000),
      reasoningEffort,
      systemInstruction: buildSystemInstruction(
        `${baseInstruction}\n\n${identity}`,
        parseEmojiStyle(process.env.DISCORD_EMOJI_STYLE),
      ),
    },
  };
}
