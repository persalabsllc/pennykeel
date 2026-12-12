import assert from 'node:assert/strict';
import test from 'node:test';
import jsQR from 'jsqr';
import {drawAuthenticatorQr} from '../public/authenticator-qr.mjs';

function canvasForDecode() {
  return {
    getContext() {
      const width = this.width;
      const pixels = this.pixels = new Uint8ClampedArray(width * this.height * 4);
      return {
        fillRect(left, top, w, h) {
          const shade = this.fillStyle === '#000' ? 0 : 255;
          for (let y=top; y<top+h; y++) {
            for (let x=left; x<left+w; x++) pixels.set([shade, shade, shade, 255], 4*(y*width+x));
          }
        }
      };
    }
  };
}

test('local authenticator QR can be independently decoded to the full original provisioning URI', () => {
  // Fixed test-only values. Cover a typical label plus a longer percent-encoded Unicode label.
  for (const email of ['demo@example.invalid', 'équipe+personal' + 'x'.repeat(42) + '@example.invalid']) {
    const uri = 'otpauth://totp/PennyKeel:' + encodeURIComponent(email) +
      '?secret=JBSWY3DPEHPK3PXP&issuer=PennyKeel&algorithm=SHA1&digits=6&period=30';
    const canvas = canvasForDecode();
    drawAuthenticatorQr(canvas, uri);
    const scan = jsQR(canvas.pixels, canvas.width, canvas.height);
    assert.equal(scan?.data, uri);
  }
});
