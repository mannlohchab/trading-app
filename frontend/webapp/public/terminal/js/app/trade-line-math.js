// All quantities are base units, and tick size and distance are in quote prices.
export function snapTradePrice(price, tick) {
  if (!(tick > 0) || !Number.isFinite(price)) return null;
  return Number((Math.round(price / tick) * tick).toFixed(12));
}

export function tradeDecimal(value) {
  return value.toFixed(12).replace(/\.?0+$/, '');
}

export function tradePreview({ side, entry, price, quantity, rate, pip }) {
  const move = (price - entry) * (side === 'BUY' ? 1 : -1);
  const distance = pip > 0 ? move / pip : move / entry * 100;
  return {
    distance: `${distance > 0 ? '+' : ''}${distance.toFixed(pip > 0 ? 1 : 2)}${pip > 0 ? ' pips' : '%'}`,
    money: move === 0 ? 0 : rate > 0 ? move * quantity * rate : null,
  };
}

export function protectionIssue(field, side, price, reference, referenceLabel = 'current price') {
  if (!(price > 0)) return 'Enter a price above zero.';
  if (!(reference > 0)) return null;
  const above = (field === 'tp') === (side === 'BUY');
  if (above ? price > reference : price < reference) return null;
  const name = field === 'tp' ? 'Take profit' : 'Stop loss';
  return `${name} must be ${above ? 'above' : 'below'} the ${referenceLabel} for a ${side === 'BUY' ? 'long' : 'short'} trade.`;
}

export function stopOrderIssue(side, price, reference) {
  if (!(price > 0)) return 'Enter a price above zero.';
  if (!(reference > 0)) return null;
  const buy = side === 'BUY';
  if (buy ? price > reference : price < reference) return null;
  return `A ${buy ? 'buy' : 'sell'} stop must be ${buy ? 'above' : 'below'} the current price.`;
}
