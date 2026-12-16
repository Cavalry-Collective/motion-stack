/**
 * Why a render got a thumbs-down. The database CHECK on `render_ratings.reason` holds the
 * same list; `migrations.test.js` stores every one of these to keep the two in step.
 *
 * | Code | What it usually means |
 * |---|---|
 * | likeness | Underfitting, or the dataset does not carry the identity |
 * | rigid | Overfitting: it copies the training photos |
 * | quality | Artefacts or bad anatomy: too strong, overtrained, or flawed dataset images |
 * | prompt | Ignores the prompt: overfitting, or captions that leave out what varies |
 * | leak | Wrong clothing, background or style: captions do not name it |
 * | angle | Fails at an angle or framing the dataset never showed: a dataset gap |
 */
export const RATING_REASONS = ["likeness", "rigid", "quality", "prompt", "leak", "angle"];
