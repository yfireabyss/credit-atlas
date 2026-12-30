"""路由模块包（APIRouter 分域）。

约定（见 docs/ARCHITECTURE.md「路由模块化」）：
- 每个域一个文件：router = APIRouter()，路由用 @router.get/@router.post 注册；
- 共享依赖（鉴权、响应构造）统一从 ..api_deps 导入；
- api.py 在文件尾部 include_router 引入，不重复注册；
- 旧函数名继续可从 api.py 导入（api.py 内 re-export），测试不受影响。
"""
