import { Bot, type Context } from "grammy";
import { config } from "../config";
import { logger } from "../logger";
import { getFlow } from "./state";
import { cmdCancel, cmdHelp, cmdStart, cmdWallet, handleSetupText } from "./commands/basic";
import { cmdFilter, handleAddLpCallback, handleAddLpText } from "./commands/filter";
import { cmdClose, cmdCollect, cmdPositions, handlePositionsCallback } from "./commands/positions";
import { cmdSettings, handleSettingsCallback, handleSettingsText } from "./commands/settings";

export function createBot(): Bot {
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN);

  // Auth: hanya user pemilik yang dilayani.
  bot.use(async (ctx, next) => {
    if (ctx.from?.id !== config.TELEGRAM_USER_ID) {
      logger.warn({ from: ctx.from?.id }, "akses ditolak");
      if (ctx.message) await ctx.reply("Bot ini privat.");
      return;
    }
    await next();
  });

  bot.command("start", cmdStart);
  bot.command("help", cmdHelp);
  bot.command("wallet", cmdWallet);
  bot.command("filter", cmdFilter);
  bot.command("positions", cmdPositions);
  bot.command("collect", cmdCollect);
  bot.command("close", cmdClose);
  bot.command("settings", cmdSettings);
  bot.command("cancel", cmdCancel);

  bot.on("callback_query:data", async (ctx) => {
    const data = ctx.callbackQuery.data;
    try {
      if (data.startsWith("flt:") || data.startsWith("pool:") || data.startsWith("lp:")) {
        await handleAddLpCallback(ctx, data);
      } else if (data.startsWith("pos:")) {
        await handlePositionsCallback(ctx, data);
      } else if (data.startsWith("set:")) {
        await handleSettingsCallback(ctx, data);
      } else {
        await ctx.answerCallbackQuery();
      }
    } catch (err) {
      logger.error({ err }, "callback error");
      await ctx.answerCallbackQuery({ text: "Error — cek pesan", show_alert: false }).catch(() => {});
      await ctx.reply(`❌ Error: ${(err as Error).message}`).catch(() => {});
    }
  });

  bot.on("message:text", async (ctx) => {
    const flow = getFlow();
    try {
      if (flow.type === "setup") await handleSetupText(ctx, flow);
      else if (flow.type === "addlp") await handleAddLpText(ctx, flow);
      else if (flow.type === "settings_edit") await handleSettingsText(ctx, flow);
      // idle: abaikan teks bebas
    } catch (err) {
      logger.error({ err }, "text handler error");
      await ctx.reply(`❌ Error: ${(err as Error).message}`).catch(() => {});
    }
  });

  bot.catch((err) => logger.error({ err: err.error }, "bot error"));
  return bot;
}

export type BotContext = Context;
