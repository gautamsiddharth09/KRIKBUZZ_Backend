import * as chatService from '../services/chatService.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { broadcastChat } from '../services/realtimeService.js';

export const recent = asyncHandler(async (req, res) => {
  res.json({ messages: await chatService.getRecentChat(req.params.id, req.query.limit) });
});

export const send = asyncHandler(async (req, res) => {
  const message = await chatService.sendChat(req.params.id, req.user, req.body.text);
  // Accepted messages only are broadcast; blocked ones throw before this line.
  await broadcastChat(req.params.id, message);
  res.status(201).json({ message });
});
