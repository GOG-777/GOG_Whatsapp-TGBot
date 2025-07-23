// === index.js ===
const fs = require('fs-extra');
const { Client, LocalAuth } = require('whatsapp-web.js');

const qrcode = require('qrcode-terminal');
const TelegramBot = require('node-telegram-bot-api');
// Event listeners control- event emitter
require('events').EventEmitter.defaultMaxListeners = 100;


// === Telegram Bot Setup ===
require('dotenv').config(); // Load env vars

const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const TELEGRAM_USER_ID = process.env.TELEGRAM_USER_ID;
const telegramBot = new TelegramBot(TELEGRAM_TOKEN, { polling: true });

// === Telegram Message Queue ===
const messageQueue = [];
let isSending = false;

function sendMessageThrottled(chatId, message) {
  messageQueue.push({ chatId, message });
  processQueue();
}

function processQueue() {
  if (isSending || messageQueue.length === 0) return;

  isSending = true;
  const { chatId, message } = messageQueue.shift();

  sendMessageThrottled(chatId, message).catch(console.error);

  setTimeout(() => {
    isSending = false;
    processQueue();
  }, 1000); // ⏱️ 1 second delay between messages
}


function escapeMarkdown(text) {
    return text
        .replace(/_/g, '\\_')
        .replace(/\*/g, '\\*')
        .replace(/\[/g, '\\[')
        .replace(/\]/g, '\\]')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)')
        .replace(/`/g, '\\`');
}

function sendTelegramMessage(text) {
  telegramBot.sendMessage(TELEGRAM_USER_ID, text, { parse_mode: 'Markdown' });
}

// === WhatsApp Client Setup ===
const client = new Client({
  authStrategy: new LocalAuth(),
  puppeteer: {
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  }
});


// === Allowed Group IDs ===
const allowedGroups = new Set([
    '120363198740226737@g.us',
    '2348149272326-1624179881@g.us',
    '120363197991841755@g.us',
    '120363046597206556@g.us',
    '120363264322083403@g.us',
    '120363349095935937@g.us',
    '2348144658380-1589134060@g.us',
    '120363399207011833@g.us',
    '120363211104442677@g.us',
    '120363239470450594@g.us',
    '120363080154598784@g.us',
    '120363029657081552@g.us'
]);

// === QR Code for First Auth ===
client.on('qr', qr => {
    qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
    console.log('✅ WhatsApp bot is ready!');
});

// === Feedback Tracker ===
let feedbackStore = {};
let feedbackCounter = 1000;

// === Group Muting System ===
const GROUPS_META_PATH = './group-meta.json';
let mutedGroups = new Set();

if (fs.existsSync(GROUPS_META_PATH)) {
    const savedData = fs.readJSONSync(GROUPS_META_PATH);
    mutedGroups = new Set(savedData.mutedGroups || []);
}

function saveMutedGroups() {
    fs.writeJSONSync(GROUPS_META_PATH, { mutedGroups: Array.from(mutedGroups) });
}

// === Telegram Group Commands ===
telegramBot.onText(/^\/groups$/, async (msg) => {
    if (msg.chat.id != TELEGRAM_USER_ID) return;

    let text = `📊 *Monitored Groups:*\n\n`;
    let index = 1;

    for (let id of allowedGroups) {
        let chat;
        try {
            chat = await client.getChatById(id);
        } catch (err) {
            console.warn(`⚠️ Could not fetch chat: ${id}`, err);
            continue;
        }

        const name = chat?.name || 'Unknown';
        const isMuted = mutedGroups.has(id) ? '🔇' : '🔔';
        text += `${index++}. ${name} — ${isMuted}\nID: \`${id}\`\n\n`;
    }

    telegramBot.sendMessage(TELEGRAM_USER_ID, text, { parse_mode: 'Markdown' });
});

telegramBot.onText(/^\/mute (.+)/, async (msg, match) => {
    if (msg.chat.id != TELEGRAM_USER_ID) return;
    const query = match[1].toLowerCase();

    for (let id of allowedGroups) {
        let chat;
        try {
            chat = await client.getChatById(id);
        } catch (err) {
            console.warn(`⚠️ Could not fetch chat for mute: ${id}`, err);
            continue;
        }

        const nameMatch = chat.name.toLowerCase();
        if (nameMatch.includes(query) || id.includes(query)) {
            mutedGroups.add(id);
            saveMutedGroups();
            return telegramBot.sendMessage(TELEGRAM_USER_ID, `🔇 *Muted:* ${chat.name}`, { parse_mode: 'Markdown' });
        }
    }

    telegramBot.sendMessage(TELEGRAM_USER_ID, `❌ Group not found. Use /groups to check names or IDs.`, { parse_mode: 'Markdown' });
});

telegramBot.onText(/^\/unmute (.+)/, async (msg, match) => {
    if (msg.chat.id != TELEGRAM_USER_ID) return;
    const query = match[1].toLowerCase();

    for (let id of allowedGroups) {
        let chat;
        try {
            chat = await client.getChatById(id);
        } catch (err) {
            console.warn(`⚠️ Could not fetch chat for unmute: ${id}`, err);
            continue;
        }

        const nameMatch = chat.name.toLowerCase();
        if (nameMatch.includes(query) || id.includes(query)) {
            mutedGroups.delete(id);
            saveMutedGroups();
            return telegramBot.sendMessage(TELEGRAM_USER_ID, `🔔 *Unmuted:* ${chat.name}`, { parse_mode: 'Markdown' });
        }
    }

    telegramBot.sendMessage(TELEGRAM_USER_ID, `❌ Group not found. Use /groups to check names or IDs.`, { parse_mode: 'Markdown' });
});

// === WhatsApp Message Deduplication Cache ===
const recentPrivateMsgs = new Set();

// === Notify when a message is deleted
client.on('message_revoke_everyone', async (after, before) => {
    const message = before || after;
    if (!message) return;

    const chat = await message.getChat();
    const sender = await message.getContact();
   const senderID = sender?.number || message.from.replace(/[@:\s]|\.?c\.us/g, '');


    // ✅ Filter: Skip if from unmonitored/muted group
    if (chat.isGroup) {
        const groupID = chat.id._serialized;
        if (!allowedGroups.has(groupID) || mutedGroups.has(groupID)) return;
    }

    let caption = '';
    let mediaBuffer = null;
    let file = null;

    if (message.hasMedia) {
        try {
            const media = await message.downloadMedia();
            if (media) {
                mediaBuffer = Buffer.from(media.data, 'base64');
                file = {
                    filename: `deleted_media.${media.mimetype?.split('/')[1] || 'dat'}`,
                    contentType: media.mimetype,
                    content: mediaBuffer
                };
            }
        } catch (e) {
            // couldn't fetch deleted media — ignore
        }
    }

    const isGroup = chat.isGroup;
    const name = isGroup ? chat.name : sender.pushname || senderID;
    const id = isGroup ? chat.id._serialized : senderID;
    const fromLine = `👤 *From:* ${name}\n🆔 \`${id}\``;

    const deletedText = message.body
        ? `💬 *Deleted Message:*\n${escapeMarkdown(message.body)}`
        : message.hasMedia
            ? '📎 *Deleted Media Message*'
            : '🗑️ *Deleted Message* (Unknown content)';

    const isViewOnce = message.isViewOnce;
    const viewOnceNote = isViewOnce ? `\n👁️💥 _This was a view-once message_` : '';

    const notif = `🗑️ *Message Deleted*\n${fromLine}\n\n${deletedText}${viewOnceNote}`;

    // ✅ Send notification to Telegram
    if (file) {
        telegramBot.sendDocument(TELEGRAM_USER_ID, file.content, {
            caption: notif,
            parse_mode: 'Markdown'
        });
    } else {
        telegramBot.sendMessage(TELEGRAM_USER_ID, notif, { parse_mode: 'Markdown' });
    }
});

    // Send Telegram message + media if available
    // Not necessary


// === WhatsApp Message Handler ===
client.on('message', async message => {
    const chat = await message.getChat();

    // === Filter: Ignore channels, status, and any non-group/non-DM types
if (
    message.to?.includes('@channel') ||
    message.from?.includes('@channel') ||
    message.to === 'status@broadcast' || 
    message.from === 'status@broadcast'
) return;

// === Detect and alert view-once media ===
client.on('message_create', async (msg) => {
    if (msg?.type === 'image' || msg?.type === 'video') {
        if (msg._data?.isViewOnce) {
            console.log('⚠️ View-once media detected');

            const sender = await msg.getContact();
            const chat = await msg.getChat();

            const senderID = (sender?.number || msg.from).replace(/[@:\s]|c\.us/g, '');

            const notify = chat.isGroup
                ? `👁️‍🗨️ *View-once media in group:* ${chat.name}\n👤 From: ${sender.pushname || senderID}`
                : `👁️‍🗨️ *View-once media in DM from:* ${senderID}`;

            sendTelegramMessage(escapeMarkdown(notify));
            msg.reply("⚠️ GeniusBot can't process view-once media. Please resend it as a regular file.");
        }
    }
});


// === Handle Media (Images, Videos, Voice Notes, Docs) ===
if (message.hasMedia) {
    const media = await message.downloadMedia();
    if (media) {
        const buffer = Buffer.from(media.data, 'base64');
        const mimetype = media.mimetype;
        const fileType = mimetype?.split('/')[0];
        const caption = message.body?.trim() || '📎 Media file';

        const sender = await message.getContact();
        const senderID = (sender?.number || message.from).replace(/[@:\s]|c\.us/g, '');


        const fileObject = {
            filename: `media.${mimetype?.split('/')[1] || 'dat'}`,
            contentType: mimetype,
            content: buffer,
        };

        const MAX_CAPTION = 1024;

        // Determine correct payload
        const isImage = fileType === 'image';
        const isVideo = fileType === 'video';
        const isVoice = fileType === 'audio' || message.type === 'ptt';
        const payload = (isImage || isVideo || isVoice) ? buffer : fileObject;

        // Group messages
        if (chat.isGroup) {
            const groupID = chat.id._serialized;
            if (!allowedGroups.has(groupID) || mutedGroups.has(groupID)) return;

            const groupMessage = `👥 *${chat.name}*
🆔 *ID:* \`${groupID}\`
👤 *From:* ${sender.pushname || senderID}
📎 *Media shared*

💬 *Caption:* ${caption}

📌 _Use:_ /mute ${groupID} | /unmute ${groupID} | /groups`;

            const mediaOpts = {
                caption: groupMessage,
                parse_mode: 'Markdown'
            };

            if (groupMessage.length > MAX_CAPTION) {
                await telegramBot.sendMessage(TELEGRAM_USER_ID, groupMessage, { parse_mode: 'Markdown' });

                if (isImage) {
                    telegramBot.sendPhoto(TELEGRAM_USER_ID, buffer);
                } else if (isVideo) {
                    telegramBot.sendVideo(TELEGRAM_USER_ID, buffer);
                } else if (isVoice) {
                    telegramBot.sendVoice(TELEGRAM_USER_ID, buffer);
                } else {
                    telegramBot.sendDocument(TELEGRAM_USER_ID, fileObject);
                }
            } else {
                if (isImage) {
                    telegramBot.sendPhoto(TELEGRAM_USER_ID, buffer, mediaOpts);
                } else if (isVideo) {
                    telegramBot.sendVideo(TELEGRAM_USER_ID, buffer, mediaOpts);
                } else if (isVoice) {
                    telegramBot.sendVoice(TELEGRAM_USER_ID, buffer, mediaOpts);
                } else {
                    telegramBot.sendDocument(TELEGRAM_USER_ID, fileObject, mediaOpts);
                }
            }

            return;
        }

        // Private (DM/Broadcast) media message
        const privateCaption = `📨 *Media from:* ${senderID}
💬 *Caption:* ${caption}

↩️ _You can reply with:_ /reply [ID] your message`;

        const privateMediaOpts = {
            caption: privateCaption,
            parse_mode: 'Markdown'
        };

        if (privateCaption.length > MAX_CAPTION) {
            await telegramBot.sendMessage(TELEGRAM_USER_ID, privateCaption, { parse_mode: 'Markdown' });

            if (isImage) {
                telegramBot.sendPhoto(TELEGRAM_USER_ID, buffer);
            } else if (isVideo) {
                telegramBot.sendVideo(TELEGRAM_USER_ID, buffer);
            } else if (isVoice) {
                telegramBot.sendVoice(TELEGRAM_USER_ID, buffer);
            } else {
                telegramBot.sendDocument(TELEGRAM_USER_ID, fileObject);
            }
        } else {
            if (isImage) {
                telegramBot.sendPhoto(TELEGRAM_USER_ID, buffer, privateMediaOpts);
            } else if (isVideo) {
                telegramBot.sendVideo(TELEGRAM_USER_ID, buffer, privateMediaOpts);
            } else if (isVoice) {
                telegramBot.sendVoice(TELEGRAM_USER_ID, buffer, privateMediaOpts);
            } else {
                telegramBot.sendDocument(TELEGRAM_USER_ID, fileObject, privateMediaOpts);
            }
        }

        return;
    }
}


    // === Group Message Forwarding ===
    if (chat.isGroup && allowedGroups.has(chat.id._serialized) && !mutedGroups.has(chat.id._serialized)) {
        const sender = await message.getContact();
        const groupMsg = `👥 *${chat.name}*
🆔 *ID:* \`${chat.id._serialized}\`
👤 ${sender.pushname || sender.number}:

${message.body}

📌 _Use:_ /mute ${chat.id._serialized} | /unmute ${chat.id._serialized} | /groups`;
        return sendTelegramMessage(groupMsg);
    }

    // === Private Message Handling ===
    if (message.from.includes('@g.us') || message.from.includes('@broadcast')) return;
    if (recentPrivateMsgs.has(message.id.id)) return;

    recentPrivateMsgs.add(message.id.id);
    setTimeout(() => recentPrivateMsgs.delete(message.id.id), 5000);

    const msg = message.body.toLowerCase();
    const sender = message.from;

    if (msg === '!ping') {
        message.reply('🏓 Pong!');
    } else if (msg === '!telegram') {
        message.reply('📲 Reach me on Telegram: https://t.me/thegenius_001');
    } else if (msg === '!instagram') {
        message.reply('📸 Hit me up on IG: https://instagram.com/thegenius_001');
    } else if (msg === '!commands' || msg === '!help') {
        message.reply(`📋 *Available Commands:*
• !ping
• !telegram
• !instagram
• !msgme <your message>
• !quote
• !reset`);
    } else if (['hi', 'hello', 'hey'].includes(msg)) {
        message.reply(`👋 Hello, I'm currently unavailable on WhatsApp.

Try one of these commands:
📲 !telegram  
📸 !instagram  
✉️ !msgme <your message>  
💯 !commands — view all available options.`);
    } else if (msg.startsWith('!msgme')) {
        const feedback = message.body.slice(7).trim();

        if (!feedback) {
            message.reply("📝 Please include a message.\n Usage: *!msgme your message here*");
        } else {
            const feedbackId = feedbackCounter++;
            feedbackStore[feedbackId] = { from: sender, message: feedback };

            const senderNumber = sender.replace(/[@:\s]/g, '');
            const telegramMessage = `🧾 *New WhatsApp Message*\n👤 *From:* ${senderNumber}\n🆔 *ID:* #${feedbackId}\n\n💬 ${feedback}\n\n↩️ *To reply:* /reply ${feedbackId} your message here`;

            sendTelegramMessage(telegramMessage);
            message.reply("✅ Got your message! I'll check it out and get back to you.");
        }
    } else if (msg === '!quote') {
       const quotes = [
    "Believe you can and you're halfway there.",
    "Success is not final; failure is not fatal.",
    "Do it with passion or not at all.",
    "Stay hungry, stay foolish.",
    "The future belongs to those who prepare for it today.",
    "Every expert was once a beginner.",
    "Make it happen. Shock everyone.",
    "Dream big. Work hard. Stay focused.",
    "You’re not late, you’re just getting started.",
    "Hustle in silence, let your success make the noise.",
    "Don't watch the clock; do what it does. Keep going.",
    "Your vibe attracts your tribe.",
    "Don’t stop when you’re tired. Stop when you’re done.",
    "You have 24 hours. Use them like you mean it.",
    "Discipline hits different when motivation fades.",
    "You're one decision away from a completely different life.",
    "It’s not luck, it’s grinding in the shadows.",
    "Grind now, glow later.",
    "You didn’t come this far to only come this far.",
    "Comfort zones are where dreams go to die.",
    "Big moves come with quiet planning.",
    "Work until you no longer have to introduce yourself.",
    "Be so good they can’t ignore you.",
    "The goal isn’t more followers. It’s more freedom.",
    "If Plan A fails, there are 25 more letters in the alphabet.",
    "Focus on progress, not perfection.",
    "You owe it to yourself to be legendary.",
    "Doubt kills more dreams than failure ever will.",
    "Be the energy you want to attract."
];

        const random = quotes[Math.floor(Math.random() * quotes.length)];
        message.reply(`🧠 *Quote of the moment:*\n\"${random}\"`);
    } else if (msg === '!reset') {
        message.reply(`♻️ Conversation reset.\nType *!commands* to see what GeniusBot can do.`);
    } else {
    message.reply(`👋 Hello, I'm currently unavailable on WhatsApp.

Try one of these commands:
📲 !telegram  
📸 !instagram  
✉️ !msgme <your message>  
💯 !commands — view all available options.`);

    // Forward message to Telegram
    const senderNumber = sender.replace(/[@:\s]/g, '');
    const notify = `📨 *New Message from:* ${senderNumber}
💬 *Text:* ${escapeMarkdown(message.body)}

↩️ _To reply:_ /pm ${senderNumber} your message`;

    sendTelegramMessage(notify);
}

});

// const axios = require('axios'); // if not already imported <import axios to use the media stuff>

// === Telegram Reply to WhatsApp ===
telegramBot.onText(/^\/reply (\d+)\s+([\s\S]+)/m, (msg, match) => {
    const chatId = msg.chat.id;
    const id = match[1];
    const replyText = match[2].trim();

    if (chatId == TELEGRAM_USER_ID) {
        const entry = feedbackStore[id];
        if (entry) {
            client.sendMessage(entry.from, `💬 Reply from Genius:\n${replyText}`);
            sendMessageThrottled(chatId, `✅ Sent to WhatsApp user #${id}.`);
        } else {
            sendMessageThrottled(chatId, "❌ No message found for that ID.");
        }
    } else {
        sendMessageThrottled(chatId, "⚠️ You're not authorized to use this bot.");
    }
});

// === Telegram Command: PM any WhatsApp number ===
telegramBot.onText(/^\/pm (\d+)\s+([\s\S]+)/m, async (msg, match) => {
    const chatId = msg.chat.id;
    if (chatId != TELEGRAM_USER_ID) return;

    const number = match[1];
    const text = match[2].trim();
    const fullJid = `${number}@c.us`;

    try {
        await client.sendMessage(fullJid, `💬 *Message from Genius:*\n${text}`);
        sendMessageThrottled(chatId, `✅ Message sent to *${number}*`, {
            parse_mode: 'Markdown'
        });
    } catch (err) {
        sendMessageThrottled(chatId, `❌ Failed to send message to *${number}*.\n_Error:_ ${err.message}`, {
            parse_mode: 'Markdown'
        });
    }
});

// === WhatsApp Edited Message Handler ===
client.on('message_edit', async (msg) => {
    const chat = await msg.getChat();
    const sender = await msg.getContact();
    const senderID = sender?.number || msg.from.replace(/[@:\s]/g, '');

    if (chat.isGroup && (!allowedGroups.has(chat.id._serialized) || mutedGroups.has(chat.id._serialized))) return;

    const chatName = chat.isGroup ? `👥 *${chat.name}*` : `👤 *${senderID}*`;
    const header = chat.isGroup ? `📝 *Edited Group Message*` : `📝 *Edited Private Message*`;

    const editedMsg = `${header}
${chatName}
🆔 \`${chat.id._serialized}\`
👤 *From:* ${sender.pushname || senderID}

💬 *New Message:* ${escapeMarkdown(msg.body)}`;

    sendTelegramMessage(editedMsg);
});


client.initialize();

// === Keep-alive Server ===
const express = require("express");
const app = express();
const PORT = process.env.PORT || 3000;

app.get("/", (req, res) => {
    res.send("GeniusBot is alive! 🔥");
});

app.listen(PORT, () => {
    console.log(`Keep-alive server running on port ${PORT}`);
});