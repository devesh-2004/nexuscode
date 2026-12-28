import express from 'express';
import {
  createRoom,
  deleteRoom,
  getRoom,
  issueWsTicket,
  joinRoom,
  listRooms,
  previewJoinRoom,
  regenerateLink,
  updateRoom,
} from '../controllers/roomController.js';
import requireAuth from '../middleware/auth.js';

const router = express.Router();

// All /api/rooms endpoints require an authenticated user.
router.use(requireAuth);

// Register static /join/:shareToken routes before /:roomId parameter routes.
router.get('/join/:shareToken', previewJoinRoom);
router.post('/join/:shareToken', joinRoom);

router.post('/', createRoom);
router.get('/', listRooms);
router.get('/:roomId', getRoom);
router.patch('/:roomId', updateRoom);
router.delete('/:roomId', deleteRoom);
router.post('/:roomId/regenerate-link', regenerateLink);
router.post('/:roomId/ws-ticket', issueWsTicket);

export default router;
