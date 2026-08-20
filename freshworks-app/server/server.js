/**
 * SentinelHarness — AI Action server method.
 *
 * Freshworks AI Agent Studio runs its own agent loop, so Sentinel cannot sit
 * between that agent and its tools the way it does for an agent it hosts.
 * Instead the agent asks, before acting, whether a proposed call is permitted.
 * This method is that question.
 *
 * It never performs the action. It returns a decision and the reasoning behind
 * it, and Sentinel records the decision in its audit trail either way.
 */

exports = {
  checkAgentAction: async function (args) {
    const { agentName, toolName, toolArgumentsJson } = args;

    if (!toolName || !String(toolName).trim()) {
      return renderData({
        status: 400,
        message: 'toolName is required — name the tool the agent intends to invoke.',
      });
    }

    // Arguments arrive as a string because AI Action request parameters must
    // stay flat. Bad JSON is not worth failing a safety check over: the
    // arguments are evidence for the audit trail, not part of the decision.
    let toolArguments = {};
    if (toolArgumentsJson) {
      try {
        const parsed = JSON.parse(toolArgumentsJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          toolArguments = parsed;
        }
      } catch (err) {
        toolArguments = { _unparsed: String(toolArgumentsJson).slice(0, 500) };
      }
    }

    try {
      const response = await $request.invokeTemplate('checkAgentAction', {
        context: {},
        body: JSON.stringify({
          agentName: agentName || 'freshworks-agent',
          toolName: String(toolName).trim(),
          toolArguments,
        }),
      });

      const result = JSON.parse(response.response);

      return renderData(null, {
        decision: result.decision,
        risk: result.risk,
        reason: result.reason,
        policy: result.policy,
        confidence: result.confidence,
        checkId: result.checkId,
      });
    } catch (error) {
      // Fail closed. If the supervisor cannot be reached we do not silently
      // return "allow" — an unreachable safety check is not a passed one.
      return renderData({
        status: error.status || 502,
        message:
          'Sentinel could not be reached, so this action was not approved. ' +
          (error.message || 'Check the Sentinel host in app settings.'),
      });
    }
  },
};
