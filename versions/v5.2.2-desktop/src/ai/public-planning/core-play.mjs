export function legalCards(hand, trick) {
    if (!trick.length)
        return [...hand];
    const followers = hand.filter(card => card.suit === trick[0].card.suit);
    return followers.length ? followers : [...hand];
}
export function trickWinner(plays, trump) {
    if (!plays.length)
        throw new Error('空墩没有赢家');
    const lead = plays[0].card.suit;
    const priority = (card) => card.suit === trump ? 2 : card.suit === lead ? 1 : 0;
    return plays.reduce((best, play) => priority(play.card) > priority(best.card) || (priority(play.card) === priority(best.card) && play.card.rank > best.card.rank) ? play : best).seat;
}
