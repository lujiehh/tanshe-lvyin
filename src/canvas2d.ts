/**
 * Lightweight zero-dependency Canvas 2D vector graphics helper.
 * Mirrors the minimal subset of vector drawing primitives used by PitchScene.
 */
export function hexToRgba(color: number, alpha = 1): string {
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;
  return alpha >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}

export class CanvasGraphics {
  constructor(public readonly ctx: CanvasRenderingContext2D) {}

  public fillStyle(color: number, alpha = 1): void {
    this.ctx.fillStyle = hexToRgba(color, alpha);
  }

  public lineStyle(width: number, color: number, alpha = 1): void {
    this.ctx.lineWidth = width;
    this.ctx.strokeStyle = hexToRgba(color, alpha);
  }

  public fillRect(x: number, y: number, w: number, h: number): void {
    this.ctx.fillRect(x, y, w, h);
  }

  public strokeRect(x: number, y: number, w: number, h: number): void {
    this.ctx.strokeRect(x, y, w, h);
  }

  private traceRoundedRect(x: number, y: number, w: number, h: number, r: number): void {
    const rad = Math.min(r, w * 0.5, h * 0.5);
    const c = this.ctx;
    c.beginPath();
    c.moveTo(x + rad, y);
    c.lineTo(x + w - rad, y);
    c.arcTo(x + w, y, x + w, y + rad, rad);
    c.lineTo(x + w, y + h - rad);
    c.arcTo(x + w, y + h, x + w - rad, y + h, rad);
    c.lineTo(x + rad, y + h);
    c.arcTo(x, y + h, x, y + h - rad, rad);
    c.lineTo(x, y + rad);
    c.arcTo(x, y, x + rad, y, rad);
    c.closePath();
  }

  public fillRoundedRect(x: number, y: number, w: number, h: number, r: number): void {
    this.traceRoundedRect(x, y, w, h, r);
    this.ctx.fill();
  }

  public strokeRoundedRect(x: number, y: number, w: number, h: number, r: number): void {
    this.traceRoundedRect(x, y, w, h, r);
    this.ctx.stroke();
  }

  public fillCircle(x: number, y: number, radius: number): void {
    if (radius <= 0) return;
    this.ctx.beginPath();
    this.ctx.arc(x, y, radius, 0, Math.PI * 2);
    this.ctx.fill();
  }

  public strokeCircle(x: number, y: number, radius: number): void {
    if (radius <= 0) return;
    this.ctx.beginPath();
    this.ctx.arc(x, y, radius, 0, Math.PI * 2);
    this.ctx.stroke();
  }

  public fillTriangle(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number
  ): void {
    const c = this.ctx;
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.lineTo(x3, y3);
    c.closePath();
    c.fill();
  }

  public beginPath(): void {
    this.ctx.beginPath();
  }

  public moveTo(x: number, y: number): void {
    this.ctx.moveTo(x, y);
  }

  public lineTo(x: number, y: number): void {
    this.ctx.lineTo(x, y);
  }

  public arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    anticlockwise = false
  ): void {
    this.ctx.arc(x, y, radius, startAngle, endAngle, anticlockwise);
  }

  public closePath(): void {
    this.ctx.closePath();
  }

  public strokePath(): void {
    this.ctx.stroke();
  }

  public fillPath(): void {
    this.ctx.fill();
  }
}
