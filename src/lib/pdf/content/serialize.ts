import type { CsOperand, CsOperation } from './tokenizer';

/** Formats a number without exponent notation and with at most 6 decimals. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error('Cannot serialize a non-finite number');
  if (Number.isInteger(value)) return String(value);
  const fixed = value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return fixed === '-0' ? '0' : fixed;
}

function hexByte(b: number): string {
  return b.toString(16).padStart(2, '0');
}

function serializeName(name: string): string {
  let out = '/';
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    const regular = c > 0x20 && c < 0x7f && !'()<>[]{}/%#'.includes(name.charAt(i));
    out += regular ? name.charAt(i) : `#${hexByte(c)}`;
  }
  return out;
}

function serializeLiteral(bytes: Uint8Array): string {
  let out = '(';
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out += `\\${String.fromCharCode(b)}`;
    else if (b === 0x0a) out += '\\n';
    else if (b === 0x0d) out += '\\r';
    else if (b < 0x20 || b > 0x7e) out += `\\${b.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(b);
  }
  return `${out})`;
}

export function serializeOperand(operand: CsOperand): string {
  switch (operand.kind) {
    case 'number':
      return formatNumber(operand.value);
    case 'string':
      return operand.hex
        ? `<${Array.from(operand.bytes, hexByte).join('')}>`
        : serializeLiteral(operand.bytes);
    case 'name':
      return serializeName(operand.value);
    case 'bool':
      return operand.value ? 'true' : 'false';
    case 'null':
      return 'null';
    case 'array':
      return `[${operand.items.map(serializeOperand).join(' ')}]`;
    case 'dict': {
      const parts: string[] = [];
      for (const [key, value] of operand.entries) {
        parts.push(`${serializeName(key)} ${serializeOperand(value)}`);
      }
      return `<<${parts.join(' ')}>>`;
    }
  }
}

/** Serializes one operation. Inline images cannot be rebuilt; copy their bytes instead. */
export function serializeOperation(operation: Pick<CsOperation, 'operator' | 'operands'>): string {
  if (operation.operator === 'BI') {
    throw new Error('Inline images must be copied from the original bytes');
  }
  const operands = operation.operands.map(serializeOperand);
  return [...operands, operation.operator].join(' ');
}

/** Converts serialized operator text (always ASCII/Latin-1) to bytes. */
export function latin1Bytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}
