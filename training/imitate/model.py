"""给候选动作打分的网络：状态和每个候选动作分别编码，拼起来再算一个分数。

同一个网络用于出牌、进贡、还贡（动作特征里标明是哪一种，状态特征里有阶段）。
特征的定义在 training/engine/src/nn/features.rs。
"""
from __future__ import annotations

import numpy as np
import torch
from torch import nn


class Scorer(nn.Module):
    def __init__(self, state_dim: int, action_dim: int, hidden: int = 512):
        super().__init__()
        self.state = nn.Sequential(nn.Linear(state_dim, hidden), nn.ReLU(), nn.Linear(hidden, hidden), nn.ReLU())
        self.action = nn.Sequential(nn.Linear(action_dim, 128), nn.ReLU())
        self.head = nn.Sequential(nn.Linear(hidden + 128, hidden // 2), nn.ReLU(), nn.Linear(hidden // 2, 1))

    def forward(self, states: torch.Tensor, actions: torch.Tensor, owner: torch.Tensor) -> torch.Tensor:
        """states [N, S]，actions [M, A]，owner [M]：每个候选属于第几个决策。返回每个候选的分数 [M]"""
        s = self.state(states)[owner]
        a = self.action(actions)
        return self.head(torch.cat([s, a], dim=1)).squeeze(1)


class Groups:
    """把一批决策（offsets 分组）变成 GPU 上算分组 softmax 要用的下标"""

    def __init__(self, offsets: np.ndarray, device: torch.device):
        counts = np.diff(offsets).astype(np.int64)
        self.n = len(counts)
        self.k = int(counts.max()) if self.n else 1
        owner = np.repeat(np.arange(self.n), counts)
        # 每个候选在自己那组里的位置
        pos = np.arange(offsets[-1]) - np.repeat(offsets[:-1].astype(np.int64), counts)
        self.owner = torch.from_numpy(owner).to(device, non_blocking=True)
        self.flat = torch.from_numpy(owner * self.k + pos).to(device, non_blocking=True)

    def padded(self, scores: torch.Tensor) -> torch.Tensor:
        """[M] 的分数 → [N, K]，空位为 -inf"""
        out = torch.full((self.n * self.k,), float("-inf"), device=scores.device, dtype=scores.dtype)
        out[self.flat] = scores
        return out.view(self.n, self.k)


def unpack(batch: dict, state_dim: int, action_dim: int):
    states = np.frombuffer(batch["states"], np.float32).reshape(-1, state_dim)
    actions = np.frombuffer(batch["actions"], np.float32).reshape(-1, action_dim)
    offsets = np.frombuffer(batch["offsets"], np.uint32).astype(np.int64)
    labels = np.frombuffer(batch["labels"], np.uint32).astype(np.int64) if "labels" in batch else None
    return states, actions, offsets, labels
