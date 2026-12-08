import { randomUUID } from 'node:crypto';
import express from 'express';
import { fail, num, str } from '../utils/helpers.js';

export function createReviewsRouter({ db, auth, emitToUsers, emitAll }) {
  const router = express.Router();

  // GET /api/reviews/tutor/:tutorId — Public reviews list for a tutor
  router.get('/reviews/tutor/:tutorId', async (req, res, next) => {
    try {
      const tutorId = req.params.tutorId;
      if (!/^[\w-]+$/.test(tutorId)) fail(404, 'Gia sư không tồn tại');

      const listing = await db.get(
        'SELECT rating, review_count FROM listings WHERE account_id = $1',
        [tutorId]
      );
      const rows = await db.all(
        `SELECT r.id, r.confirmation_id, r.user_id, r.tutor_id, r.rating, r.comment, r.created_at,
                a.name AS reviewer_name, tc.title AS class_title, tc.subject AS class_subject
         FROM reviews r
         JOIN accounts a ON a.id = r.user_id
         JOIN teaching_confirmations tc ON tc.id = r.confirmation_id
         WHERE r.tutor_id = $1
         ORDER BY r.created_at DESC`,
        [tutorId]
      );

      res.json({
        tutorId,
        rating: listing?.rating == null ? null : Number(listing.rating),
        reviewCount: Number(listing?.review_count ?? rows.length),
        reviews: rows.map(r => ({
          id: r.id,
          confirmationId: r.confirmation_id,
          userId: r.user_id,
          tutorId: r.tutor_id,
          reviewerName: r.reviewer_name,
          classTitle: r.class_title,
          classSubject: r.class_subject,
          rating: Number(r.rating),
          comment: r.comment,
          createdAt: Number(r.created_at),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/reviews — Learner submits 1-5 star review for a completed class
  router.post('/reviews', auth.requireRole('user'), async (req, res, next) => {
    try {
      const learner = req.account;
      const confirmationId = str(req.body?.confirmationId, 'Mã lớp học', 1, 100);
      const rating = num(req.body?.rating, 'Số sao đánh giá', 1, 5, true);
      const comment = str(req.body?.comment ?? '', 'Nhận xét', 0, 1000);
      const now = Date.now();
      const reviewId = randomUUID();

      const { created, listing } = await db.withTransaction(async tx => {
        const cls = await tx.get(
          'SELECT * FROM teaching_confirmations WHERE id = $1 AND learner_id = $2',
          [confirmationId, learner.id]
        );
        if (!cls) fail(404, 'Không tìm thấy khóa học của bạn.');
        if (cls.status !== 'completed') {
          fail(400, 'Chỉ có thể đánh giá sau khi khóa học đã hoàn thành.');
        }

        const existing = await tx.get(
          'SELECT id FROM reviews WHERE confirmation_id = $1',
          [cls.id]
        );
        if (existing) {
          fail(409, 'Bạn đã đánh giá khóa học này rồi.');
        }

        await tx.run(
          `INSERT INTO reviews (id, confirmation_id, user_id, tutor_id, listing_id, rating, comment, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [reviewId, cls.id, learner.id, cls.tutor_id, cls.listing_id, rating, comment, now]
        );

        const created = await tx.get('SELECT * FROM reviews WHERE id = $1', [reviewId]);
        const listing = await tx.get('SELECT rating, review_count FROM listings WHERE account_id = $1', [cls.listing_id]);
        return { created, listing };
      });

      emitToUsers?.([created.tutor_id], 'review:created', { tutorId: created.tutor_id });
      emitAll?.('catalog', {});

      res.status(201).json({
        id: created.id,
        confirmationId: created.confirmation_id,
        tutorId: created.tutor_id,
        rating: Number(created.rating),
        comment: created.comment,
        createdAt: Number(created.created_at),
        listingRating: listing?.rating == null ? null : Number(listing.rating),
        listingReviewCount: Number(listing?.review_count ?? 1),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
