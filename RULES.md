# Guandan (掼蛋) — Game Rules

Guandan ("throwing eggs") is a four-player team climbing card game from Jiangsu, China.
This document describes the rules **exactly as they are implemented in this project**.
The defaults live in `DEFAULT_RULES` in [`src/rules.ts`](src/rules.ts).

Chinese terms are given in brackets the first time they appear, to help players who know the
game in Chinese.

---

## 1. Players, teams and cards

- **4 players in 2 teams.** Partners sit opposite each other: seats 1 & 3 are Team A, seats 2 & 4 are Team B.
- **Two standard decks with jokers**: 108 cards in total. Each player is dealt **27 cards**.
- Players take turns in seat order (1 → 2 → 3 → 4 → 1 …).

## 2. Levels and card ranking

Each team has a **level** (级), which starts at **2** and climbs towards **A**.
The current game is played at the level of the team that finished first in the previous game.
In the very first game both teams are on 2, so the level is 2.

Cards of the current level are called **level cards** (级牌). They are promoted above the aces:

```
2 < 3 < 4 < 5 < 6 < 7 < 8 < 9 < 10 < J < Q < K < A < level card < small joker < big joker
```

(The level rank is taken out of its normal place. For example, when playing level 7, the order is
`2 3 4 5 6 8 9 10 J Q K A 7 small-joker big-joker`.)

Suits do not matter for ranking. They only matter for straight flushes.

### Wild cards (逢人配)

The two **level cards of hearts** (红桃级牌) are wild. A wild card can stand in for **any card except a joker**.
It can complete a pair, a straight, a bomb, a straight flush (of any suit), and so on.

## 3. Playing a game

1. In the first game, a random player leads. In later games, see [Tribute](#6-tribute-进贡-and-return-还贡).
2. The leader may play **any valid combination** (see below).
3. Going around the table, each player must either **beat** the combination on the table or **pass** (不要).
4. When everyone else passes, the player who made the last play wins the trick and **leads again** with any combination.
5. **Passing the lead to your partner (接风):** if a player plays their last card and nobody
   who still has cards beats it, the lead passes to **that player's partner**.
6. The game continues until three players have run out of cards. The finishing order gives the places:

| Place | Chinese |
|-------|---------|
| 1st   | 头游 (Head) |
| 2nd   | 二游 |
| 3rd   | 三游 |
| 4th (last) | 末游 (Tail) |

**Card count announcement (报牌):** a player's remaining card count is shown to everyone only once
they have **10 or fewer** cards left. Spectators can always see every player's count.

## 4. Valid combinations (牌型)

| Combination | Chinese | Cards | Example |
|---|---|---|---|
| Single | 单张 | 1 | `8` |
| Pair | 对子 | 2 | `8 8` |
| Triple | 三张 | 3 | `8 8 8` |
| Full house | 三带二 | 5 = a triple + a pair | `8 8 8 4 4` |
| Straight | 顺子 | exactly 5 consecutive ranks | `5 6 7 8 9` |
| Tube | 三连对 | exactly 3 consecutive pairs | `5 5 6 6 7 7` |
| Plate | 钢板 | exactly 2 consecutive triples | `5 5 5 6 6 6` |
| Bomb | 炸弹 | 4 or more cards of the same rank | `8 8 8 8` |
| Straight flush | 同花顺 | a straight in a single suit | `5♠ 6♠ 7♠ 8♠ 9♠` |
| Joker bomb | 天王炸 | all four jokers | 🃏🃏🃏🃏 |

Details:

- **Aces in sequences.** In straights, tubes and plates an ace can be high (`10 J Q K A`) or low
  (`A 2 3 4 5`, `A A 2 2 3 3`, `A A A 2 2 2`). Sequences **cannot wrap around** (`K A 2 3 4` is not valid).
- **Level cards in sequences** keep their normal position. For example, when playing level 7,
  `5 6 7 8 9` is still a valid straight.
- **Jokers** cannot be used in straights, tubes, plates or straight flushes.
- **A full house's pair may be a pair of jokers** (`8 8 8` + two small jokers), but the triple cannot be jokers.
- **Five of a kind is a bomb, not a full house.** A triple plus a pair of the same rank (`8 8 8 8 8`)
  counts as a 5-card bomb.

## 5. Beating a combination

### Non-bombs

A non-bomb can only be beaten by the **same combination type with the same number of cards**
and a higher rank:

- Singles, pairs, triples: compare the rank (using the ranking in section 2).
- Full house: compare the **triple** only. The pair does not matter.
- Straight, tube, plate: compare the **highest card** of the sequence. Here the level card counts at its
  normal position, and an ace used low counts as 1.

### Bombs

Any bomb beats any non-bomb. Bombs are ranked against each other like this, from weakest to strongest:

```
4-card bomb < 5-card bomb < straight flush < 6-card bomb < 7-card bomb < 8-card bomb … < joker bomb
```

- Between two bombs of the **same size**, the higher rank wins (a bomb of level cards beats a bomb of aces).
- Between two straight flushes, the one with the higher top card wins.
- The **joker bomb** (all four jokers) beats everything.

## 6. Tribute (进贡) and return (还贡)

From the second game on, the losing side pays **tribute** before play starts.

### Who pays

- **Double loss (双下):** if the winning team finished 1st and 2nd, **both** losers pay tribute.
  The higher of the two tribute cards goes to the 1st-place player and the lower one to the 2nd-place player.
  If the two cards are equal, the player who comes **right after the 1st-place player in turn order**
  (头游的下家) gives their card to 1st place.
- **Single loss (单下):** otherwise, the **last-place** player pays tribute to the **1st-place** player.
  - This applies even if 1st and last place are on the same team.
  - The 3rd-place player never pays tribute.

### Refusing tribute (抗贡)

If the paying side holds **both big jokers** between them, no tribute is paid. The previous
1st-place player then leads.

### Which card to give

- The tribute card must be the **highest card in your hand, not counting the wild heart level cards**.
  If your highest card is a wild card, you keep it and give your next-highest card.
- In the app, you pick the tribute card yourself. A card that breaks this rule is rejected
  with the message "不合规定" (not allowed).

### Returning a card

- Each player who receives tribute must **return one card ranked 10 or lower** (no jokers).
  Level cards count as higher than aces, so they cannot be returned.
- If you have no such card, you may return your lowest card.
- All tribute and return cards are shown to every player.

### Who leads after tribute

The player who paid tribute to the 1st-place player leads. If there was no tribute (or it was
refused), the previous 1st-place player leads.

## 7. Scoring: going up levels (升级)

At the end of each game, **only the team of the 1st-place player goes up**. How far it goes up depends
on where the partner finished:

| Partner of the 1st-place player finished | Levels gained |
|---|---|
| 2nd (双上, "double up") | **+3** |
| 3rd | **+2** |
| 4th (last) | **+1** |

The other team stays where it is. The next game is played at the winning team's new level.

## 8. Winning the match: passing A (过 A)

- A team at level **A** must **win a game at its own A level** to win the whole match: its player
  finishes 1st **and the partner is not last**.
- **Three failures:** after a team's **third failed attempt** at A, it drops back to **2**.
  - Special case: if that same game was won by the team (1st place, partner last), the team first drops
    to 2 and **then goes up 1 level**, so it plays at **3** next.

## 9. Quick reference

| Situation | Rule |
|---|---|
| Wild card | Heart level card = any card except a joker |
| Strongest normal card | Big joker > small joker > level card > A |
| Bomb order | 4 < 5 < straight flush < 6 < 7 < … < four jokers |
| Can a full house use jokers? | Only as the pair |
| Straight length | Exactly 5 cards |
| Level gain | Partner 2nd → +3, 3rd → +2, last → +1 |
| Win the match | Win at your own A with your partner not last |
| A failures | 3rd failure → back to 2 |
| Tribute card | Highest card except wild cards |
| Return card | 10 or lower |
