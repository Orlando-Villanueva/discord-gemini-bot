import {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  SlashCommandBuilder,
} from "discord.js";

export const commandBuilders = [
  new SlashCommandBuilder()
    .setName("ping")
    .setDescription("Check whether the bot is online."),
  new SlashCommandBuilder()
    .setName("ask")
    .setDescription("Ask the AI a question.")
    .addStringOption((option) =>
      option
        .setName("prompt")
        .setDescription("What you want the bot to answer.")
        .setRequired(true),
    )
    .addBooleanOption((option) =>
      option
        .setName("search")
        .setDescription("Let the AI search the web for this answer."),
    ),
  new ContextMenuCommandBuilder()
    .setName("Ask About Message")
    .setType(ApplicationCommandType.Message),
];

export const commands = commandBuilders.map((command) => command.toJSON());
