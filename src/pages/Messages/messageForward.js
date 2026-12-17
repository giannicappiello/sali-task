import { canSelectChatUser, chatUserName } from "./chatDirectory.js";

export function forwardRecipients(conversations, writableIds, users, actor, query = "") {
  const search = query.trim().toLocaleLowerCase("it");
  return [
    ...conversations.filter(chat => writableIds.includes(chat.id)).map(chat => ({
      value: `chat:${chat.id}`, label: chat.title || "Conversazione", kind: "chat", id: chat.id,
    })),
    ...users.filter(user => canSelectChatUser(actor, user)).map(user => ({
      value: `user:${user.id}`, label: chatUserName(user), kind: "user", id: user.id,
    })),
  ].filter(item => item.label.toLocaleLowerCase("it").includes(search));
}
