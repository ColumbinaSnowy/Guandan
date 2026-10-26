import { cardLabel } from '../cards';
import type { Pattern, PatternType } from '../patterns';

export const PATTERN_NAMES: Record<PatternType, string> = {
  single: '单张',
  pair: '对子',
  triple: '三张',
  fullHouse: '三带二',
  straight: '顺子',
  tube: '三连对',
  plate: '钢板',
  bomb: '炸弹',
  straightFlush: '同花顺',
  jokerBomb: '天王炸',
};

export function patternName(p: Pattern): string {
  return p.type === 'bomb' ? `${p.length}张炸弹` : PATTERN_NAMES[p.type];
}

export function describePattern(p: Pattern): string {
  return `${patternName(p)} ${p.cards.map(cardLabel).join(' ')}`;
}

export const PLACE_NAMES = ['头游', '二游', '三游', '末游'];
