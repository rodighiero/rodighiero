# site.data.network_client — read by home.html's #net-data script tag.
#
# The browser's share of _data/network.json, and only that. The file on disk is
# read by three surfaces with three different appetites: publication.html reads
# membership from `clusters`, home.html's Liquid builds the cluster cards from
# the same data and quotes `params` in the network
# legend — both at build time — while the network view's JavaScript needs a much
# smaller thing at run time. Inlining the whole file served the third from the
# union of all three, and every visitor paid for it in the homepage's HTML,
# including the majority who never open the network view.
#
# So this projects out exactly what the JS reads, established by grepping the
# module rather than by guessing:
#
#   nodes[]  slug, title, url, x, y, tr?, related[]{slug, sim}
#   links[]  source, target, fb?
#   canvas, params
#   clusters[] title, members (node indices) — the stage's cluster names
#
# What it drops is the rest of clusters[]: label, terms, span, description… are card
# text, rendered server-side; the view needs only a name and which nodes to put it
# over, as indices into nodes[]. Fields no reader used at all have been taken out of
# network.json itself, so nodes[] and links[] pass whole today; the lists below keep
# a field added there for a build-time reader from reaching every visitor unasked.
#
# `tr` and `fb` are absent rather than false: the JS reads both through !!.
#
# If the view ever needs another field, add it here — not by falling back to
# inlining the whole file, which is the state this replaced.
class Jekyll::NetworkClientGenerator < Jekyll::Generator
  priority :high
  safe true

  def generate(site)
    net = site.data['network']
    unless net.is_a?(Hash) && net['nodes'].is_a?(Array) && net['links'].is_a?(Array)
      Jekyll.logger.warn 'system_network_client:',
                         '_data/network.json missing or malformed — the network view will not render'
      return
    end

    site.data['network_client'] = {
      'nodes'  => net['nodes'].map { |n| node_for(n) },
      'links'  => net['links'].map { |l| link_for(l) },
      'canvas' => net['canvas'],
      'params' => net['params'],
      'clusters' => clusters_for(net),
    }
  end

  private

  def node_for(node)
    node.slice('slug', 'title', 'url', 'x', 'y', 'tr', 'related')
  end

  def clusters_for(net)
    idx = {}
    net['nodes'].each_with_index { |n, i| idx[n['slug']] = i }
    (net['clusters'] || []).map do |c|
      { 'title' => c['title'], 'members' => c['slugs'].map { |s| idx[s] }.compact }
    end
  end

  def link_for(link)
    link.slice('source', 'target', 'fb')
  end
end
