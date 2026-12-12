import qrcode from './qr-generator-2.0.4.mjs';

// Draw directly into the enrollment dialog. The provisioning URI never becomes a resource URL.
export function drawAuthenticatorQr(canvas, provisioningUri) {
  const uri = new URL(provisioningUri);
  if (uri.protocol !== 'otpauth:' || uri.host !== 'totp' || !/^[A-Z2-7]+$/i.test(uri.searchParams.get('secret') || '')) {
    throw new Error('Unable to display the authenticator code.');
  }
  const qr = qrcode(0, 'M');
  qr.addData(uri.href, 'Byte');
  qr.make();
  const count = qr.getModuleCount(), margin = 4, scale = 4;
  const side = (count + 2 * margin) * scale;
  canvas.width = canvas.height = side;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Unable to display the authenticator code.');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, side, side);
  context.fillStyle = '#000';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) context.fillRect((col + margin) * scale, (row + margin) * scale, scale, scale);
    }
  }
}
