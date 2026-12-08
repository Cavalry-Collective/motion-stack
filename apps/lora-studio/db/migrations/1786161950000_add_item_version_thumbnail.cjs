// Review's tile grid loads slowly because every tile fetches the full-resolution
// generation. A thumbnail rides the same successful-generation webhook as the full
// image (../../api/src/modules/dataset/service/generate-item-thumbnail.js), so
// it lives beside `pathname` on the same version row it thumbnails. Nullable: existing
// versions have none, and a resize failure must never cost the delivered image.

exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumns("item_versions", {
    thumbnail_pathname: { type: "text" },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumns("item_versions", ["thumbnail_pathname"]);
};
