"""
Lets server-side code (the MCP tools) call the portal's own endpoint functions
as an already-authenticated user, so there is one copy of the business rules.

Endpoints call `get_current_user(request)`; that function recognises this class
and loads the user by id instead of reading a session token. It is a Python
type, not a header or a flag, so nothing sent over HTTP can produce one.
"""


class InternalRequest:
    def __init__(self, user_id: str, source: str = "mcp"):
        if not user_id:
            raise ValueError("InternalRequest needs a user_id")
        self.user_id = user_id
        self.source = source
        self.cookies = {}
        self.headers = {}
        self.query_params = {}
