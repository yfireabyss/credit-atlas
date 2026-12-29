// 统一平台模型目录（种子数据）：来自 t430 DSH 中 WorkBuddy 与 Trae 平台供应的完整模型目录（MiniMax 平台已剔除；WorkBuddy/Trae 供应的 minimax-* 系列模型保留）。
// 同名模型（归一化名称一致）跨平台合并为一条记录，bindings 保存各平台原始模型 ID 与规格；
// 同平台同名但 ID 不同的模型保留为独立条目，避免互相覆盖。
// 管理员可在「模型与路由 → 平台模型目录」配置 exposed（对外暴露）与 rotation（平台轮换顺序/策略）。
export const MODEL_CATALOG_SEED = [
  {
    "id": "balanced-model",
    "name": "均衡",
    "group": "均衡",
    "exposed": false,
    "hidden": true,
    "hiddenReason": "WorkBuddy 平台内置三档模式（快速/均衡/极致），仅平台自用，不对外暴露",
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "balanced-model",
        "contextWindow": 300000,
        "maxTokens": 48000,
        "creditMultiplier": 0.5,
        "input": [
          "text",
          "image"
        ],
        "tools": true,
        "description": "兼顾速度与质量，适合大多数日常工作"
      }
    }
  },
  {
    "id": "deep-model",
    "name": "极致",
    "group": "极致",
    "exposed": false,
    "hidden": true,
    "hiddenReason": "WorkBuddy 平台内置三档模式（快速/均衡/极致），仅平台自用，不对外暴露",
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "deep-model",
        "contextWindow": 300000,
        "maxTokens": 48000,
        "creditMultiplier": 1,
        "input": [
          "text",
          "image"
        ],
        "tools": true,
        "description": "优先深度与准确性，适合复杂分析和高要求任务"
      }
    }
  },
  {
    "id": "deepseek-v4-flash",
    "name": "DeepSeek-V4-Flash",
    "group": "deepseek-v4-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "DeepSeek-V4-Flash",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.1,
        "input": [
          "text"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "deepseek-v4-pro",
    "name": "DeepSeek-V4-Pro",
    "group": "deepseek-v4-pro",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "deepseek-v4-pro",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "creditMultiplier": 0.51,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "DeepSeek-V4-Pro",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.36,
        "input": [
          "text"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "deepseek-v4-pro-official",
    "name": "DeepSeek-V4-Pro",
    "group": "deepseek-v4-pro",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "DeepSeek-V4-Pro-Official",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.36,
        "input": [
          "text"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "deepseek-v4.1-flash",
    "name": "DeepSeek-V4.1-Flash",
    "group": "deepseek-v4-1-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "deepseek-v4.1-flash",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "creditMultiplier": 0.11,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "deepseek-v4.1-flash",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.06,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "doubao-seed-2.0-code",
    "name": "Doubao-Seed-2.0-Code",
    "group": "doubao-seed-2-0-code",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "Doubao-Seed-2.0-Code",
        "contextWindow": 184000,
        "maxTokens": 32768,
        "creditMultiplier": 0.39,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "doubao-seed-2.1-pro",
    "name": "Seed-2.1-Pro-0915",
    "group": "seed-2-1-pro-0915",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "Doubao-Seed-2.1-Pro",
        "contextWindow": 256000,
        "maxTokens": 32000,
        "creditMultiplier": 0.8,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "doubao-seed-2.1-turbo",
    "name": "Seed-2.1-Turbo",
    "group": "seed-2-1-turbo",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "Doubao-Seed-2.1-Turbo",
        "contextWindow": 256000,
        "maxTokens": 32000,
        "creditMultiplier": 0.2,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "doubao-seed-code",
    "name": "Seed-Code",
    "group": "seed-code",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "Doubao-Seed-Code",
        "contextWindow": 184000,
        "maxTokens": 32000,
        "creditMultiplier": 0.06,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "doubao-seed-evolving",
    "name": "Seed-Evolving",
    "group": "seed-evolving",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "Doubao-Seed-Evolving",
        "contextWindow": 256000,
        "maxTokens": 32000,
        "creditMultiplier": 0.8,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "doubao_1_8",
    "name": "Doubao-Seed-1.8",
    "group": "doubao-seed-1-8",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "doubao_1_8",
        "creditMultiplier": 0.15,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "fast-model",
    "name": "快速",
    "group": "快速",
    "exposed": false,
    "hidden": true,
    "hiddenReason": "WorkBuddy 平台内置三档模式（快速/均衡/极致），仅平台自用，不对外暴露",
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "fast-model",
        "contextWindow": 300000,
        "maxTokens": 48000,
        "creditMultiplier": 0.15,
        "input": [
          "text",
          "image"
        ],
        "tools": true,
        "description": "优先响应速度，适合简单任务与快速问答"
      }
    }
  },
  {
    "id": "glm-5",
    "name": "GLM-5",
    "group": "glm-5",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "glm-5",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.7,
        "input": [
          "text"
        ]
      }
    }
  },
  {
    "id": "glm-5.1",
    "name": "GLM-5.1",
    "group": "glm-5-1",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "glm-5.1",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.83,
        "input": [
          "text"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "glm-5.2",
    "name": "GLM-5.2",
    "group": "glm-5-2",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "glm-5.2",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "creditMultiplier": 0.79,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "glm-5.2",
        "contextWindow": 168000,
        "maxTokens": 32000,
        "creditMultiplier": 0.78,
        "tools": true
      }
    }
  },
  {
    "id": "glm-5.3",
    "name": "GLM-5.3",
    "group": "glm-5-3",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "glm-5.3",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "creditMultiplier": 0.69,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "glm-5.3",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.78,
        "input": [
          "text"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "glm-5.3-flash",
    "name": "GLM-5.3-Flash",
    "group": "glm-5-3-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "glm-5.3-flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "creditMultiplier": 0.08,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "glm-5.3-flash",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.08,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "glm-5.3-flashx",
    "name": "GLM-5.3-FlashX",
    "group": "glm-5-3-flashx",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "glm-5.3-flashx",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.31,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "glm-5.4",
    "name": "GLM-5.4",
    "group": "glm-5-4",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "glm-5.4",
        "contextWindow": 1000000,
        "maxTokens": 32768,
        "creditMultiplier": 0.69,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "glm-5.4",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.78,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "glm-5v-turbo",
    "name": "GLM-5V-Turbo",
    "group": "glm-5v-turbo",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "glm-5v-turbo",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.51,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "hy4.1-flash",
    "name": "Hy4.1 flash",
    "group": "hy4-1-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "hy4.1-flash",
        "contextWindow": 960000,
        "maxTokens": 64000,
        "creditMultiplier": 0,
        "input": [
          "text",
          "image"
        ],
        "tools": true,
        "description": "更轻量、更高效的日常主力模型。适合日常办公等高频、规模化场景"
      }
    }
  },
  {
    "id": "hy4.1-flash-paid",
    "name": "Hy4.1 flash",
    "group": "hy4-1-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "hy4.1-flash-paid",
        "contextWindow": 960000,
        "maxTokens": 64000,
        "creditMultiplier": 0.03,
        "input": [
          "text",
          "image"
        ],
        "tools": true,
        "description": "更轻量、更高效的日常主力模型。适合日常办公等高频、规模化场景"
      }
    }
  },
  {
    "id": "hy4flash",
    "name": "Hy4 flash",
    "group": "hy4-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "hy4flash",
        "contextWindow": 960000,
        "maxTokens": 64000,
        "creditMultiplier": 0.03,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "hy4flash-free",
    "name": "Hy4 flash",
    "group": "hy4-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "hy4flash-free",
        "contextWindow": 960000,
        "maxTokens": 64000,
        "creditMultiplier": 0,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "hy4std",
    "name": "Hy4",
    "group": "hy4",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "hy4std",
        "contextWindow": 960000,
        "maxTokens": 64000,
        "creditMultiplier": 0.29,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "kimi-k2.5",
    "name": "Kimi-K2.5",
    "group": "kimi-k2-5",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "kimi-k2.5",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.48,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "kimi-k2.6",
    "name": "Kimi-K2.6",
    "group": "kimi-k2-6",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "kimi-k2.6",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.75,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "kimi-k2.7-code",
    "name": "Kimi-K2.7-Code",
    "group": "kimi-k2-7-code",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "kimi-k2.7-code",
        "contextWindow": 168000,
        "maxTokens": 32000,
        "creditMultiplier": 0.83
      }
    }
  },
  {
    "id": "kimi-k2.8-preview",
    "name": "Kimi-K2.8-Preview",
    "group": "kimi-k2-8-preview",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "kimi-k2.8-preview",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "creditMultiplier": 0.77,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "kimi-k3-1",
    "name": "Kimi-K3",
    "group": "kimi-k3",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "kimi-k3-1",
        "contextWindow": 1000000,
        "maxTokens": 32000,
        "creditMultiplier": 1.62,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "kimi-k3",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 1.83,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "kimi-k3.1-pro",
    "name": "Kimi-K3.1-Pro",
    "group": "kimi-k3-1-pro",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "kimi-k3.1-pro",
        "contextWindow": 1000000,
        "maxTokens": 32000,
        "creditMultiplier": 0.97,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "kimi-k3.1-pro",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 1.2,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "kimi-k3.1-pro-highspeed",
    "name": "Kimi-K3.1-Pro-Highspeed",
    "group": "kimi-k3-1-pro-highspeed",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "kimi-k3.1-pro-highspeed",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 1.91,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "kimi-k3.2-flash",
    "name": "Kimi-K3.2-Flash",
    "group": "kimi-k3-2-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "kimi-k3.2-flash",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "creditMultiplier": 0.1,
        "input": [
          "text",
          "image"
        ],
        "tools": true,
        "description": "Kimi 首个 Flash 模型，主打速度、成本与性能的平衡，面向日常高频任务和低延迟场景。"
      }
    }
  },
  {
    "id": "kuka-t",
    "name": "Kuka-T",
    "group": "kuka-t",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "Kuka-T",
        "contextWindow": 300000,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "mimo-v2.6-flash",
    "name": "MiMo-V2.6-Flash",
    "group": "mimo-v2-6-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "mimo-v2.6-flash",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.06,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "mimo-v2.6-pro",
    "name": "Xiaomi MiMo-V2.6-Pro",
    "group": "mimo-v2-6-pro",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "mimo-v2.6-pro",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.15,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      },
      "workbuddy": {
        "modelId": "mimo-v2.6-pro",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "creditMultiplier": 0.13,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "minimax-m2.7",
    "name": "MiniMax-M2.7",
    "group": "minimax-m2-7",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "minimax-m2.7",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.27,
        "input": [
          "text"
        ]
      }
    }
  },
  {
    "id": "minimax-m3",
    "name": "MiniMax-M3",
    "group": "minimax-m3",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "minimax-m3",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.26,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "minimax-m3.1-flash",
    "name": "MiniMax-M3.1-Flash",
    "group": "minimax-m3-1-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "minimax-m3.1-flash",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "creditMultiplier": 0.08,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "minimax-m3.1-flash",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.09,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "minimax-m4",
    "name": "MiniMax-M4",
    "group": "minimax-m4",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "minimax-m4",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "creditMultiplier": 0.35,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "minimax-m4",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.37,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "minimax-m4-highspeed",
    "name": "MiniMax-M4-Highspeed",
    "group": "minimax-m4-highspeed",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "minimax-m4-highspeed",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "creditMultiplier": 0.7,
        "input": [
          "text",
          "image"
        ],
        "tools": true,
        "description": "MiniMax-M4 高速版，同等效果，输出速度约标准版的 2~3 倍"
      }
    }
  },
  {
    "id": "qwen-3.5",
    "name": "Qwen3.5-Plus",
    "group": "qwen3-5-plus",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "qwen-3.5",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.26,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "qwen-3.6-plus",
    "name": "Qwen3.6-Plus",
    "group": "qwen3-6-plus",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "qwen-3.6-plus",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "creditMultiplier": 0.26,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "qwen-3.7-plus",
    "name": "Qwen3.7-Plus",
    "group": "qwen3-7-plus",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "qwen-3.7-plus",
        "contextWindow": 168000,
        "maxTokens": 32000,
        "creditMultiplier": 0.25,
        "tools": true
      }
    }
  },
  {
    "id": "qwen3.8-flash",
    "name": "Qwen3.8-Flash",
    "group": "qwen3-8-flash",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "qwen3.8-flash",
        "contextWindow": 300000,
        "creditMultiplier": 0.08,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "qwen3.8-max",
    "name": "Qwen3.8-Max",
    "group": "qwen3-8-max",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "trae": {
        "modelId": "qwen3.8-max",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 1.5,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "qwen4-max",
    "name": "Qwen4-Max",
    "group": "qwen4-max",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "qwen4-max",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "creditMultiplier": 0.53,
        "input": [
          "text",
          "image"
        ],
        "tools": true,
        "description": "阿里巴巴Qwen4系列2.4T旗舰大模型，原生视觉能力，支持百万上下文窗口。"
      },
      "trae": {
        "modelId": "qwen4-max",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.69,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  },
  {
    "id": "space-bunny",
    "name": "Space-Bunny",
    "group": "space-bunny",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "space-bunny",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "creditMultiplier": 0.08,
        "input": [
          "text",
          "image"
        ]
      }
    }
  },
  {
    "id": "step-5",
    "name": "Step-5",
    "group": "step-5",
    "exposed": false,
    "rotation": {
      "strategy": "inherit",
      "platformOrder": [
        "workbuddy",
        "trae"
      ]
    },
    "bindings": {
      "workbuddy": {
        "modelId": "step-5",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "creditMultiplier": 0.33,
        "input": [
          "text",
          "image"
        ]
      },
      "trae": {
        "modelId": "step-5-preview",
        "contextWindow": 300000,
        "maxTokens": 32000,
        "creditMultiplier": 0.61,
        "input": [
          "text",
          "image"
        ],
        "tools": true
      }
    }
  }
  ,{
    "id": "deepseek-web-chat",
    "name": "DeepSeek web端 · 对话",
    "group": "DeepSeek web端",
    "exposed": false,
    "rotation": { "strategy": "inherit", "platformOrder": ["deepseek-web"] },
    "bindings": {
      "deepseek-web": {
        "modelId": "deepseek-chat",
        "contextWindow": 128000,
        "maxTokens": 32000,
        "creditMultiplier": 0,
        "input": ["text"],
        "tools": false
      }
    }
  },{
    "id": "deepseek-web-think",
    "name": "DeepSeek web端 · 深度思考",
    "group": "DeepSeek web端",
    "exposed": false,
    "rotation": { "strategy": "inherit", "platformOrder": ["deepseek-web"] },
    "bindings": {
      "deepseek-web": {
        "modelId": "deepseek-think",
        "contextWindow": 128000,
        "maxTokens": 32000,
        "creditMultiplier": 0,
        "input": ["text"],
        "tools": false
      }
    }
  },{
    "id": "deepseek-web-search",
    "name": "DeepSeek web端 · 联网搜索",
    "group": "DeepSeek web端",
    "exposed": false,
    "rotation": { "strategy": "inherit", "platformOrder": ["deepseek-web"] },
    "bindings": {
      "deepseek-web": {
        "modelId": "deepseek-search",
        "contextWindow": 128000,
        "maxTokens": 32000,
        "creditMultiplier": 0,
        "input": ["text"],
        "tools": false
      }
    }
  },{
    "id": "deepseek-web-r1",
    "name": "DeepSeek web端 · R1",
    "group": "DeepSeek web端",
    "exposed": false,
    "rotation": { "strategy": "inherit", "platformOrder": ["deepseek-web"] },
    "bindings": {
      "deepseek-web": {
        "modelId": "deepseek-r1",
        "contextWindow": 128000,
        "maxTokens": 32000,
        "creditMultiplier": 0,
        "input": ["text"],
        "tools": false
      }
    }
  }

];
export function seedModelCatalog() {
  return JSON.parse(JSON.stringify(MODEL_CATALOG_SEED));
}
